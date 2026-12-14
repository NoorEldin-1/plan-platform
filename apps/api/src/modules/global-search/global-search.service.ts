import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import { can } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';
import type { Actor } from '../organizations/actor.js';
import { holdsAnywhere, visibleDepartments } from '../organizations/authz.js';
import { canReadProject, projectResource } from '../projects/index.js';
import type {
  ArticleHitDto,
  GlobalSearchDto,
  GlobalSearchQuery,
  PersonHitDto,
  ProjectHitDto,
  TaskHitDto,
} from './global-search.schemas.js';

/** Candidates fetched per hit wanted: the permission re-check drops some, so ask for more than is shown. */
const OVERFETCH = 4;
const contains = (q: string) => ({ contains: q, mode: 'insensitive' as const });

const PROJECT_ACCESS = {
  id: true,
  organizationId: true,
  workspaceId: true,
  departmentId: true,
  ownerMembershipId: true,
  visibility: true,
} as const;

/**
 * Global search (reference `/search`). Four groups, each answered from the module that owns the data and each
 * filtered with the same rule as that module's own screens: projects with `canReadProject`, tasks with `task.read`
 * on the project, people with `member.read` (department scoped grants stay inside their departments) and
 * knowledge articles through the knowledge search (the search adapter, whose candidates are re-checked). A group
 * the caller may not read is simply empty. RLS is the outer wall around everything.
 */
@Injectable()
export class GlobalSearchService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly knowledge: KnowledgeService,
  ) {}

  async search(actor: Actor, query: GlobalSearchQuery): Promise<GlobalSearchDto> {
    const want = (g: GlobalSearchQuery['type']) => !query.type || query.type === g;
    // One group after the other: each opens its own tenant transaction, and four at once from a single request
    // could exhaust a small connection pool (the transaction start would time out under load).
    const projects = want('projects') ? await this.projects(actor, query) : [];
    const tasks = want('tasks') ? await this.tasks(actor, query) : [];
    const people = want('people') ? await this.people(actor, query) : [];
    const articles = want('articles') ? await this.articles(actor, query) : [];
    return { q: query.q, groups: { projects, tasks, people, articles } };
  }

  private async projects(actor: Actor, query: GlobalSearchQuery): Promise<ProjectHitDto[]> {
    if (!holdsAnywhere(actor.principal, 'project.read')) return [];
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.project.findMany({
          where: {
            organizationId: actor.organizationId,
            OR: [
              { code: contains(query.q) },
              { title: contains(query.q) },
              { titleAr: contains(query.q) },
              { clientReference: contains(query.q) },
            ],
          },
          select: {
            ...PROJECT_ACCESS,
            code: true,
            title: true,
            titleAr: true,
            status: true,
            members: { where: { membershipId: actor.membershipId }, select: { id: true } },
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          take: query.limit * OVERFETCH,
        }),
      { db: this.db },
    );
    return rows
      .filter((p) => canReadProject(actor.principal, p, p.members.length > 0))
      .slice(0, query.limit)
      .map((p) => ({
        id: p.id,
        code: p.code,
        title: p.title,
        titleAr: p.titleAr,
        status: p.status,
      }));
  }

  private async tasks(actor: Actor, query: GlobalSearchQuery): Promise<TaskHitDto[]> {
    if (!holdsAnywhere(actor.principal, 'task.read')) return [];
    const { rows, projects } = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const found = await tx.task.findMany({
          where: {
            organizationId: actor.organizationId,
            deletedAt: null,
            OR: [{ code: contains(query.q) }, { title: contains(query.q) }],
          },
          orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
          take: query.limit * OVERFETCH,
        });
        const list = await tx.project.findMany({
          where: {
            organizationId: actor.organizationId,
            id: { in: [...new Set(found.map((t) => t.projectId))] },
          },
          select: {
            ...PROJECT_ACCESS,
            code: true,
            title: true,
            titleAr: true,
            members: { where: { membershipId: actor.membershipId }, select: { id: true } },
          },
        });
        return { rows: found, projects: new Map(list.map((p) => [p.id, p])) };
      },
      { db: this.db },
    );
    const items: TaskHitDto[] = [];
    for (const t of rows) {
      const p = projects.get(t.projectId);
      if (!p || !canReadProject(actor.principal, p, p.members.length > 0)) continue;
      if (!can(actor.principal, 'task.read', projectResource(p))) continue;
      items.push({
        id: t.id,
        code: t.code,
        title: t.title,
        status: t.status,
        project: { id: p.id, code: p.code, title: p.title, titleAr: p.titleAr },
      });
      if (items.length === query.limit) break;
    }
    return items;
  }

  private async people(actor: Actor, query: GlobalSearchQuery): Promise<PersonHitDto[]> {
    const visibility = visibleDepartments(actor.principal, ['member.read']);
    if (visibility !== 'all' && visibility.departmentIds.length === 0) return [];
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.membership.findMany({
          where: {
            organizationId: actor.organizationId,
            status: 'active',
            ...(visibility === 'all' ? {} : { departmentId: { in: visibility.departmentIds } }),
            user: { OR: [{ displayName: contains(query.q) }, { email: contains(query.q) }] },
          },
          select: {
            id: true,
            title: true,
            user: { select: { displayName: true, email: true } },
          },
          orderBy: [{ user: { displayName: 'asc' } }, { id: 'asc' }],
          take: query.limit,
        }),
      { db: this.db },
    );
    return rows.map((m) => ({
      membershipId: m.id,
      displayName: m.user.displayName,
      email: m.user.email,
      title: m.title ?? null,
    }));
  }

  private async articles(actor: Actor, query: GlobalSearchQuery): Promise<ArticleHitDto[]> {
    if (!holdsAnywhere(actor.principal, 'knowledge.read')) return [];
    const { items } = await this.knowledge.search(actor, { q: query.q, limit: query.limit });
    return items.map((i) => ({
      id: i.id,
      title: i.title,
      kind: i.kind,
      status: i.status,
      snippet: i.snippet,
    }));
  }
}
