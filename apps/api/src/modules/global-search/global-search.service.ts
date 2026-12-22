import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient } from '@plan/database';
import { can } from '@plan/permissions';
import { normalizedSql, searchTerms } from '@plan/search';
import { DB } from '../../database/database.module.js';
import { AiRetrievalService, type RetrievalHit } from '../ai/ai.retrieval.service.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';
import type { Actor } from '../organizations/actor.js';
import { holdsAnywhere, visibleDepartments } from '../organizations/authz.js';
import { canReadProject, projectResource } from '../projects/index.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import type {
  ArticleHitDto,
  GlobalSearchDto,
  GlobalSearchQuery,
  PersonHitDto,
  ProjectHitDto,
  TaskHitDto,
} from './global-search.schemas.js';
import { fuseHybrid, SEMANTIC_ONLY_MIN_SCORE, type ScoredId } from './global-search.rank.js';

/** Candidates fetched per hit wanted: the permission re-check drops some, so ask for more than is shown. */
const OVERFETCH = 4;
const contains = (q: string) => ({ contains: q, mode: 'insensitive' as const });
/** Shorter queries skip the semantic path (typing a name, a code): keyword search answers them alone. */
const SEMANTIC_MIN_CHARS = 3;
const SNIPPET_CHARS = 240;
/** Upper bound of semantic candidates per search (before the per-group read checks). */
const SEARCH_SEMANTIC_MAX = 30;

interface Semantic {
  projects: ScoredId[];
  tasks: ScoredId[];
  articles: RetrievalHit[];
}
const NO_SEMANTIC: Semantic = { projects: [], tasks: [], articles: [] };

/**
 * Keyword match over the given column expressions (constants of this file, never user input): the literal query
 * (case-insensitive) OR every Arabic-aware stem of it in the normalized text (ASSIST-11, see `@plan/search`).
 */
function keywordMatch(columns: readonly string[], q: string): Prisma.Sql {
  const doc = columns.map((c) => `coalesce(${c}, '')`).join(` || ' ' || `);
  const literal = Prisma.sql`strpos(lower(${Prisma.raw(doc)}), ${q.toLowerCase()}) > 0`;
  const terms = searchTerms(q);
  if (terms.length === 0) return literal;
  return Prisma.sql`(${literal} OR NOT EXISTS (
    SELECT 1 FROM unnest(${terms}::text[]) v WHERE strpos(${Prisma.raw(normalizedSql(`(${doc})`))}, v) = 0))`;
}

const PROJECT_ACCESS = {
  id: true,
  organizationId: true,
  workspaceId: true,
  departmentId: true,
  ownerMembershipId: true,
  visibility: true,
  deletedAt: true,
} as const;

/**
 * Global search (reference `/search`). Four groups, each answered from the module that owns the data and each
 * filtered with the same rule as that module's own screens: projects with `canReadProject`, tasks with `task.read`
 * on the project, people with `member.read` (department scoped grants stay inside their departments) and
 * knowledge articles through the knowledge search (the search adapter, whose candidates are re-checked). A group
 * the caller may not read is simply empty. RLS is the outer wall around everything.
 */
/**
 * Global search (reference `/search`). Four groups, each answered from the module that owns the data and each
 * filtered with the same rule as that module's own screens: projects with `canReadProject`, tasks with `task.read`
 * on the project, people with `member.read` (department scoped grants stay inside their departments) and
 * knowledge articles through the knowledge search (the search adapter, whose candidates are re-checked). A group
 * the caller may not read is simply empty. RLS is the outer wall around everything.
 *
 * Hybrid (ASSIST-11): keyword matching is Arabic-aware (normalized + lightly stemmed on both sides), and when the
 * caller asks for it (`semantic=1`) and the organization has AI on and an embedding index, one semantic query runs alongside and its candidates are merged by
 * reciprocal rank fusion. Semantic candidates go through EXACTLY the same per-group read checks as keyword ones
 * (loaded by id, then filtered), so they can never surface a record the caller could not open. AI off, no index,
 * budget exhausted or an outage: keyword results only, no error.
 */
@Injectable()
export class GlobalSearchService {
  private readonly log = new Logger('GlobalSearch');

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly knowledge: KnowledgeService,
    private readonly retrieval: AiRetrievalService,
    private readonly flags: FeatureFlagsService,
  ) {}

  async search(actor: Actor, query: GlobalSearchQuery): Promise<GlobalSearchDto> {
    const want = (g: GlobalSearchQuery['type']) => !query.type || query.type === g;
    // The semantic query (one embedding + one vector query) runs while the keyword queries do. The keyword groups
    // stay one after the other: each opens its own tenant transaction, and four at once from a single request could
    // exhaust a small connection pool (the transaction start would time out under load).
    const semantic =
      want('projects') || want('tasks') || want('articles')
        ? this.semantic(actor, query)
        : Promise.resolve(NO_SEMANTIC);
    const projectIds = want('projects') ? await this.projectIds(actor, query) : [];
    const taskIds = want('tasks') ? await this.taskIds(actor, query) : [];
    const people = want('people') ? await this.people(actor, query) : [];
    const keywordArticles = want('articles') ? await this.keywordArticles(actor, query) : [];
    const sem = await semantic;
    const projects = want('projects')
      ? await this.projects(
          actor,
          query,
          fuseHybrid(projectIds, sem.projects, SEMANTIC_ONLY_MIN_SCORE.project),
        )
      : [];
    const tasks = want('tasks')
      ? await this.tasks(actor, query, fuseHybrid(taskIds, sem.tasks, SEMANTIC_ONLY_MIN_SCORE.task))
      : [];
    const articles = want('articles')
      ? await this.articles(actor, query, keywordArticles, sem.articles)
      : [];
    return { q: query.q, groups: { projects, tasks, people, articles } };
  }

  /** Semantic candidates (never throws: any failure means keyword-only). Ids only; the groups re-check them. */
  private async semantic(actor: Actor, query: GlobalSearchQuery): Promise<Semantic> {
    if (query.semantic !== '1' || query.q.trim().length < SEMANTIC_MIN_CHARS) return NO_SEMANTIC;
    try {
      if (!(await this.flags.isEnabled(actor.organizationId, 'ai'))) return NO_SEMANTIC;
      const hits = await this.retrieval.semantic(
        actor,
        query.q,
        Math.min(query.limit * 3, SEARCH_SEMANTIC_MAX),
      );
      const of = (t: RetrievalHit['sourceType']) => hits.filter((h) => h.sourceType === t);
      const scored = (h: RetrievalHit): ScoredId => ({ id: h.sourceId, score: h.score });
      return {
        projects: of('project').map(scored),
        tasks: of('task').map(scored),
        articles: of('knowledge_document'),
      };
    } catch (error) {
      this.log.debug(`semantic search skipped: ${String(error)}`);
      return NO_SEMANTIC;
    }
  }

  private async projectIds(actor: Actor, query: GlobalSearchQuery): Promise<string[]> {
    if (!holdsAnywhere(actor.principal, 'project.read')) return [];
    const match = keywordMatch(
      ['p."code"', 'p."title"', 'p."title_ar"', 'p."client_reference"'],
      query.q,
    );
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.$queryRaw<{ id: string }[]>(Prisma.sql`
          SELECT p."id"::text AS id FROM "projects" p
           WHERE p."organization_id" = ${actor.organizationId}::uuid AND ${match}
           ORDER BY p."updated_at" DESC, p."id" LIMIT ${query.limit * OVERFETCH}`),
      { db: this.db },
    );
    return rows.map((r) => r.id);
  }

  /** Loads the merged candidates by id and keeps those `canReadProject` allows, in merged order. */
  private async projects(
    actor: Actor,
    query: GlobalSearchQuery,
    ids: string[],
  ): Promise<ProjectHitDto[]> {
    if (ids.length === 0 || !holdsAnywhere(actor.principal, 'project.read')) return [];
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.project.findMany({
          where: { organizationId: actor.organizationId, id: { in: ids } },
          select: {
            ...PROJECT_ACCESS,
            code: true,
            title: true,
            titleAr: true,
            status: true,
            members: { where: { membershipId: actor.membershipId }, select: { id: true } },
          },
        }),
      { db: this.db },
    );
    const byId = new Map(rows.map((p) => [p.id, p]));
    return ids
      .map((id) => byId.get(id))
      .filter((p): p is NonNullable<typeof p> => !!p)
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

  private async taskIds(actor: Actor, query: GlobalSearchQuery): Promise<string[]> {
    if (!holdsAnywhere(actor.principal, 'task.read')) return [];
    const match = keywordMatch(['t."code"', 't."title"'], query.q);
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.$queryRaw<{ id: string }[]>(Prisma.sql`
          SELECT t."id"::text AS id FROM "tasks" t
           WHERE t."organization_id" = ${actor.organizationId}::uuid AND t."deleted_at" IS NULL AND ${match}
           ORDER BY t."updated_at" DESC, t."id" LIMIT ${query.limit * OVERFETCH}`),
      { db: this.db },
    );
    return rows.map((r) => r.id);
  }

  /** Loads the merged candidates by id and keeps those readable (project readable + `task.read`), in merged order. */
  private async tasks(
    actor: Actor,
    query: GlobalSearchQuery,
    ids: string[],
  ): Promise<TaskHitDto[]> {
    if (ids.length === 0 || !holdsAnywhere(actor.principal, 'task.read')) return [];
    const { rows, projects } = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const found = await tx.task.findMany({
          where: { organizationId: actor.organizationId, deletedAt: null, id: { in: ids } },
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
    const byId = new Map(rows.map((t) => [t.id, t]));
    const items: TaskHitDto[] = [];
    for (const id of ids) {
      const t = byId.get(id);
      if (!t) continue;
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
    }));
  }

  /** Keyword articles: the knowledge search (adapter candidates re-checked with the knowledge read rule). */
  private async keywordArticles(actor: Actor, query: GlobalSearchQuery): Promise<ArticleHitDto[]> {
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

  /**
   * Merges keyword and semantic articles. A semantic-only candidate is loaded through the knowledge module's own
   * per-record rule (`loadVisible`, the rule keyword hits are re-checked with); what it refuses is dropped silently.
   */
  private async articles(
    actor: Actor,
    query: GlobalSearchQuery,
    keyword: ArticleHitDto[],
    semantic: RetrievalHit[],
  ): Promise<ArticleHitDto[]> {
    if (!holdsAnywhere(actor.principal, 'knowledge.read')) return [];
    const byId = new Map(keyword.map((a) => [a.id, a]));
    // A semantic-only article must be a strong match (see SEMANTIC_ONLY_MIN_SCORE); keyword hits are never dropped.
    semantic = semantic.filter(
      (h) => byId.has(h.sourceId) || h.score >= SEMANTIC_ONLY_MIN_SCORE.article,
    );
    const extra = semantic.filter((h) => !byId.has(h.sourceId));
    if (extra.length > 0) {
      await withTenant(
        actor.organizationId,
        actor.userId,
        async (tx) => {
          for (const h of extra) {
            try {
              const row = await this.knowledge.loadVisible(tx, actor, h.sourceId);
              byId.set(row.id, {
                id: row.id,
                title: row.title,
                kind: row.kind,
                status: row.status,
                snippet: h.snippet.replace(/\s+/g, ' ').trim().slice(0, SNIPPET_CHARS),
              });
            } catch (error) {
              if (error instanceof HttpException && [403, 404].includes(error.getStatus()))
                continue;
              throw error;
            }
          }
        },
        { db: this.db },
      );
    }
    return fuseHybrid(
      keyword.map((a) => a.id),
      semantic.map((h) => ({ id: h.sourceId, score: h.score })),
      SEMANTIC_ONLY_MIN_SCORE.article,
    )
      .map((id) => byId.get(id))
      .filter((a): a is ArticleHitDto => !!a)
      .slice(0, query.limit);
  }
}
