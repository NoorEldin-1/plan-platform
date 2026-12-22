import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient } from '@plan/database';
import { can } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import { GoalsService } from '../goals/goals.service.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';
import type { Actor } from '../organizations/actor.js';
import { canReadProject, projectResource } from '../projects/index.js';
import {
  MY_TASKS_SCAN_CAP,
  type MyDocumentDto,
  type MyDocumentsPage,
  type MyDocumentsQuery,
  type MyGoalDto,
  type MyGoalsPage,
  type MyGoalsQuery,
  type MyProjectDto,
  type MyProjectsPage,
  type MyProjectsQuery,
  type MyTaskDto,
  type MyTasksPage,
  type MyTasksQuery,
} from './my-work.schemas.js';

const DONE = ['completed', 'cancelled'] as const;
const MY_PROJECTS_SCAN_CAP = 300;
const OPEN_PROJECT_STATUSES = ['draft', 'active', 'on_hold'] as const;
const day = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * "My workspace" reads (task 2.12): the caller's own assigned tasks across projects. Every row goes through the
 * same visibility rule as the project and task APIs (`project.read` + project visibility, and `task.read` on the
 * project's scopes), so a task of a project the caller can no longer see never appears. RLS is the outer wall.
 */
@Injectable()
export class MyWorkService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly goals: GoalsService,
    private readonly knowledge: KnowledgeService,
  ) {}

  async tasks(actor: Actor, query: MyTasksQuery): Promise<MyTasksPage> {
    const where: Prisma.TaskWhereInput = {
      organizationId: actor.organizationId,
      deletedAt: null,
      assignees: { some: { membershipId: actor.membershipId } },
      ...(query.view === 'open' ? { status: { notIn: [...DONE] } } : {}),
      ...(query.from || query.to
        ? {
            dueDate: {
              ...(query.from ? { gte: new Date(`${query.from}T00:00:00Z`) } : {}),
              ...(query.to ? { lte: new Date(`${query.to}T00:00:00Z`) } : {}),
            },
          }
        : {}),
    };
    const { rows, projects } = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const found = await tx.task.findMany({
          where,
          orderBy: [
            { dueDate: { sort: 'asc', nulls: 'last' } },
            { createdAt: 'asc' },
            { id: 'asc' },
          ],
          take: MY_TASKS_SCAN_CAP + 1,
        });
        const ids = [...new Set(found.map((t) => t.projectId))];
        const list = await tx.project.findMany({
          where: { organizationId: actor.organizationId, id: { in: ids } },
          select: {
            id: true,
            organizationId: true,
            workspaceId: true,
            departmentId: true,
            ownerMembershipId: true,
            visibility: true,
            deletedAt: true,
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

    const today = day(new Date());
    const items: MyTaskDto[] = [];
    let more = rows.length > MY_TASKS_SCAN_CAP;
    for (const r of rows.slice(0, MY_TASKS_SCAN_CAP)) {
      const p = projects.get(r.projectId);
      if (!p) continue;
      if (!canReadProject(actor.principal, p, p.members.length > 0)) continue;
      if (!can(actor.principal, 'task.read', projectResource(p))) continue;
      if (items.length === query.limit) {
        more = true;
        break;
      }
      const due = r.dueDate ? day(r.dueDate) : null;
      items.push({
        id: r.id,
        code: r.code,
        title: r.title,
        status: r.status,
        version: r.version,
        priority: r.priority,
        startDate: r.startDate ? day(r.startDate) : null,
        dueDate: due,
        overdue: due !== null && due < today && !DONE.includes(r.status as never),
        project: { id: p.id, code: p.code, title: p.title, titleAr: p.titleAr },
      });
    }
    return { items, truncated: more };
  }

  /**
   * Projects the caller owns or is a member of. Same visibility rule as `GET /projects` (`canReadProject`), so a
   * project the caller lost access to never shows, even while a stale membership row exists.
   */
  async projects(actor: Actor, query: MyProjectsQuery): Promise<MyProjectsPage> {
    const { rows, open } = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const found = await tx.project.findMany({
          where: {
            organizationId: actor.organizationId,
            ...(query.view === 'active' ? { status: { in: [...OPEN_PROJECT_STATUSES] } } : {}),
            OR: [
              { ownerMembershipId: actor.membershipId },
              { members: { some: { membershipId: actor.membershipId } } },
            ],
          },
          select: {
            id: true,
            organizationId: true,
            workspaceId: true,
            departmentId: true,
            ownerMembershipId: true,
            visibility: true,
            deletedAt: true,
            code: true,
            title: true,
            titleAr: true,
            status: true,
            startDate: true,
            targetDate: true,
            members: {
              where: { membershipId: actor.membershipId },
              select: { id: true, role: true },
            },
          },
          orderBy: [{ targetDate: 'asc' }, { code: 'asc' }, { id: 'asc' }],
          take: MY_PROJECTS_SCAN_CAP + 1,
        });
        const counts = await tx.task.groupBy({
          by: ['projectId'],
          where: {
            organizationId: actor.organizationId,
            deletedAt: null,
            status: { notIn: [...DONE] },
            projectId: { in: found.map((p) => p.id) },
            assignees: { some: { membershipId: actor.membershipId } },
          },
          _count: { _all: true },
        });
        return {
          rows: found,
          open: new Map(counts.map((c) => [c.projectId, c._count._all])),
        };
      },
      { db: this.db },
    );
    const items: MyProjectDto[] = [];
    let more = rows.length > MY_PROJECTS_SCAN_CAP;
    for (const p of rows.slice(0, MY_PROJECTS_SCAN_CAP)) {
      if (!canReadProject(actor.principal, p, p.members.length > 0)) continue;
      if (items.length === query.limit) {
        more = true;
        break;
      }
      const owner = p.ownerMembershipId === actor.membershipId;
      items.push({
        id: p.id,
        code: p.code,
        title: p.title,
        titleAr: p.titleAr,
        status: p.status,
        relation: owner ? 'owner' : 'member',
        memberRole: p.members[0]?.role ?? null,
        startDate: day(p.startDate),
        targetDate: day(p.targetDate),
        myOpenTasks: open.get(p.id) ?? 0,
      });
    }
    return { items, truncated: more };
  }

  /**
   * Objectives the caller owns or whose key result they own. Read through `GoalsService.list`, so the department
   * scoped `goal.read` rule is the one and only visibility rule.
   */
  async goalsOf(actor: Actor, query: MyGoalsQuery): Promise<MyGoalsPage> {
    const owned = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.keyResult.findMany({
          where: { organizationId: actor.organizationId, ownerMembershipId: actor.membershipId },
          select: { objectiveId: true },
        }),
      { db: this.db },
    );
    const viaKeyResult = new Set(owned.map((k) => k.objectiveId));
    const { items } = await this.goals.list(actor, { status: 'all' });
    const mine: MyGoalDto[] = [];
    for (const o of items) {
      const isOwner = o.owner.membershipId === actor.membershipId;
      if (!isOwner && !viaKeyResult.has(o.id)) continue;
      if (query.view === 'open' && o.status === 'closed') continue;
      mine.push({
        id: o.id,
        title: o.title,
        status: o.status,
        relation: isOwner ? 'owner' : 'key_result_owner',
        department: o.department,
        periodStart: o.periodStart,
        periodEnd: o.periodEnd,
        progress: o.progress,
        confidence: o.confidence,
        keyResultCount: o.keyResultCount,
      });
    }
    return { items: mine };
  }

  /** Knowledge documents the caller wrote, or is the designated reviewer of, that the caller may still read. */
  async documents(actor: Actor, query: MyDocumentsQuery): Promise<MyDocumentsPage> {
    const { items } = await this.knowledge.listDocuments(actor, { status: query.status });
    const mine: MyDocumentDto[] = [];
    for (const d of items) {
      const author = d.author.membershipId === actor.membershipId;
      const reviewer = d.reviewer?.membershipId === actor.membershipId;
      if (!author && !reviewer) continue;
      mine.push({
        id: d.id,
        title: d.title,
        kind: d.kind,
        status: d.status,
        relation: author ? 'author' : 'reviewer',
        department: d.department,
        updatedAt: d.updatedAt,
      });
    }
    return { items: mine };
  }
}
