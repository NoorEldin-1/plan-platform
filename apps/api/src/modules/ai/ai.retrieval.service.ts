import { createHash } from 'node:crypto';
import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { EMBEDDING_DIMENSION } from '@plan/ai-sdk';
import { Prisma, setTenantContext, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import { AiGatewayService } from '../ai-gateway/index.js';
import { KnowledgeService } from '../knowledge/index.js';
import type { Actor } from '../organizations/actor.js';
import { departmentResource } from '../organizations/authz.js';
import { ProjectsService, canReadProject, projectResource } from '../projects/index.js';
import { TasksService } from '../tasks/index.js';
import { RATE_LIMIT_STORE } from '../../common/security/rate-limit.config.js';
import type { RateLimitStore } from '../../common/security/rate-limit.store.js';
import { QueryEmbeddingCache } from './query-embedding-cache.js';

/** Semantic (embedding-paid) global searches per user per organization per minute; beyond it: keyword only. */
export const SEMANTIC_SEARCHES_PER_MINUTE = 30;

export type SourceType = 'knowledge_document' | 'task' | 'project';

/** A retrieved chunk the caller is allowed to read (re-checked at query time). */
export interface RetrievalHit {
  sourceType: SourceType;
  sourceId: string;
  title: string;
  snippet: string;
  score: number;
}

const CHUNK_CHARS = 1500;
const MAX_CHUNKS = 8;
/** Queued sources (re)embedded per query: bounded so a query never turns into a bulk job. */
export const INDEX_BATCH = 16;
/** Candidates fetched per round: the first round is enough almost always; later rounds only when readable hits are few. */
const ROUNDS = [40, 200, 1000] as const;
/** HNSW candidate list per scan step (see {@link nearest}). */
const HNSW_EF_SEARCH = 200;
export const MAX_HITS = 6;
/**
 * Cosine similarity a global-search semantic hit must reach. Nearest-neighbour search always returns something, so
 * without a floor every search would be padded with unrelated records; related text with text-embedding-3-small
 * scores well above it (also across Arabic / English), unrelated text below.
 */
export const SEMANTIC_MIN_SCORE = 0.3;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Splits text into at most {@link MAX_CHUNKS} chunks of about {@link CHUNK_CHARS} characters, on whitespace. */
export function chunkText(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > 0 && chunks.length < MAX_CHUNKS) {
    if (rest.length <= CHUNK_CHARS) {
      chunks.push(rest);
      break;
    }
    const cut = rest.lastIndexOf(' ', CHUNK_CHARS);
    const at = cut > CHUNK_CHARS / 2 ? cut : CHUNK_CHARS;
    chunks.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  return chunks;
}

/** pgvector literal of a vector produced by the gateway (finite numbers, the platform dimension). */
export function vectorLiteral(v: readonly number[]): string {
  if (v.length !== EMBEDDING_DIMENSION || !v.every((x) => Number.isFinite(x))) {
    throw new Error(`an embedding must be ${EMBEDDING_DIMENSION} finite numbers`);
  }
  return `[${v.join(',')}]`;
}

interface SourceDoc {
  title: string;
  text: string;
  projectId: string | null;
  departmentId: string | null;
}

/**
 * Knowledge retrieval (task 4.4). Indexing: the worker marks changed sources in `ai_index_queue` from outbox events;
 * the API (re)embeds them through the AI gateway, so budgets, redaction and audit apply. Querying: vector search
 * inside the caller's organization (RLS), then EVERY hit is re-checked with the caller's current permissions through
 * the owning module (a document they may not see, a task of a project they are not in, are dropped) before any
 * text reaches the model or the caller.
 */
@Injectable()
export class AiRetrievalService {
  private readonly logger = new Logger('AiRetrieval');

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly gateway: AiGatewayService,
    private readonly knowledge: KnowledgeService,
    private readonly tasks: TasksService,
    private readonly projects: ProjectsService,
    @Inject(RATE_LIMIT_STORE) private readonly limits: RateLimitStore,
  ) {}

  /** Query embeddings reused across searches (model + normalized text; no tenant or user data in the key). */
  readonly queryCache = new QueryEmbeddingCache();

  /** Organization-only transaction (no user): the background indexer. */
  private inOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.$transaction(
      async (tx) => {
        await setTenantContext(tx, { orgId });
        return fn(tx);
      },
      { timeout: 15_000, maxWait: 5_000 },
    );
  }

  private ctxTx<T>(ctx: IndexContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return ctx.actorId
      ? withTenant(ctx.orgId, ctx.actorId, fn, { db: this.db })
      : this.inOrg(ctx.orgId, fn);
  }

  private tenant<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /** Reads the indexable text of a source (organization-scoped only: the result never leaves this service). */
  private async source(
    tx: Tx,
    orgId: string,
    type: SourceType,
    id: string,
  ): Promise<SourceDoc | null> {
    if (type === 'knowledge_document') {
      const d = await tx.knowledgeDocument.findFirst({ where: { id, organizationId: orgId } });
      if (!d || d.status === 'archived') return null;
      return {
        title: d.title,
        text: `${d.title}\n${d.bodyText}`,
        projectId: null,
        departmentId: d.departmentId,
      };
    }
    if (type === 'task') {
      const t = await tx.task.findFirst({ where: { id, organizationId: orgId, deletedAt: null } });
      if (!t) return null;
      return {
        title: `${t.code} ${t.title}`,
        text: `${t.code} ${t.title}\n${t.description ?? ''}`,
        projectId: t.projectId,
        departmentId: t.departmentId,
      };
    }
    const p = await tx.project.findFirst({ where: { id, organizationId: orgId } });
    if (!p) return null;
    return {
      title: `${p.code} ${p.title}`,
      text: `${p.code} ${p.title}\n${p.objective ?? ''}`,
      projectId: p.id,
      departmentId: p.departmentId,
    };
  }

  /**
   * (Re)embeds up to {@link INDEX_BATCH} queued sources of the organization. Unchanged chunks are not re-embedded.
   * A queue row is only removed if it was not re-queued meanwhile. Returns how many sources were processed.
   */
  processQueue(actor: Actor, limit = INDEX_BATCH): Promise<number> {
    return this.index(
      {
        orgId: actor.organizationId,
        actorId: actor.userId,
        correlationId: actor.correlationId ?? null,
      },
      limit,
    );
  }

  /**
   * Same, for an explicit context: `actorId: null` is the background indexer (charged to the organization's AI
   * budget, no user). Gateway errors (budget, outage) propagate; the queue rows stay for a later attempt.
   */
  async index(ctx: IndexContext, limit = INDEX_BATCH): Promise<number> {
    const queued = await this.ctxTx(ctx, (tx) =>
      tx.aiIndexQueue.findMany({
        where: { organizationId: ctx.orgId },
        orderBy: { enqueuedAt: 'asc' },
        take: limit,
      }),
    );
    let done = 0;
    for (const q of queued) {
      const type = q.sourceType as SourceType;
      const plan = await this.ctxTx(ctx, async (tx) => {
        const doc = await this.source(tx, ctx.orgId, type, q.sourceId);
        const chunks = doc ? chunkText(doc.text) : [];
        const existing = await tx.$queryRaw<{ content_hash: string }[]>`
          SELECT "content_hash" FROM "embeddings"
           WHERE "organization_id" = ${ctx.orgId}::uuid AND "source_type" = ${type}
             AND "source_id" = ${q.sourceId}::uuid ORDER BY "chunk_index"`;
        const same =
          existing.length === chunks.length &&
          chunks.every((c, i) => existing[i]?.content_hash === sha256(`${doc?.title}\n${c}`));
        return { doc, chunks, same };
      });
      let vectors: number[][] = [];
      let model = '';
      if (plan.doc && plan.chunks.length > 0 && !plan.same) {
        const res = await this.gateway.embed({
          orgId: ctx.orgId,
          actorId: ctx.actorId,
          purpose: 'assistant.index',
          input: plan.chunks,
          correlationId: ctx.correlationId,
        });
        vectors = res.vectors;
        model = res.model;
      }
      await this.ctxTx(ctx, async (tx) => {
        if (!plan.same) {
          await tx.$executeRaw`
            DELETE FROM "embeddings" WHERE "organization_id" = ${ctx.orgId}::uuid
               AND "source_type" = ${type} AND "source_id" = ${q.sourceId}::uuid`;
          for (const [i, chunk] of plan.chunks.entries()) {
            const doc = plan.doc!;
            await tx.$executeRaw`
              INSERT INTO "embeddings" ("organization_id", "source_type", "source_id", "chunk_index", "project_id",
                                        "department_id", "title", "content", "content_hash", "embedding", "model")
              VALUES (${ctx.orgId}::uuid, ${type}, ${q.sourceId}::uuid, ${i}, ${doc.projectId}::uuid,
                      ${doc.departmentId}::uuid, ${doc.title.slice(0, 500)}, ${chunk},
                      ${sha256(`${doc.title}\n${chunk}`)}, ${vectorLiteral(vectors[i] ?? [])}::vector, ${model})`;
          }
        }
        await tx.aiIndexQueue.deleteMany({
          where: {
            organizationId: ctx.orgId,
            sourceType: type,
            sourceId: q.sourceId,
            enqueuedAt: q.enqueuedAt,
          },
        });
      });
      done += 1;
    }
    return done;
  }

  /** True when the caller may read the source right now (checked by the module that owns it). */
  private async mayRead(tx: Tx, actor: Actor, type: SourceType, id: string): Promise<boolean> {
    try {
      if (type === 'knowledge_document') await this.knowledge.loadVisible(tx, actor, id);
      else if (type === 'task') {
        const loaded = await this.tasks.loadTask(tx, actor, id);
        this.tasks.requireTask(loaded, actor, 'task.read', { allowArchived: true });
      } else await this.projects.loadReadable(tx, actor, id);
      return true;
    } catch (error) {
      if (error instanceof HttpException && [403, 404].includes(error.getStatus())) return false;
      throw error;
    }
  }

  /**
   * What the caller may use the assistant on, from the permission engine: the projects they can read AND hold `ai.use`
   * on (their tasks and the project itself are candidates), the departments whose knowledge they can read AND hold
   * `ai.use` on, and whether that holds for organization-level knowledge. Computed per request from the live grants.
   */
  private async access(tx: Tx, actor: Actor): Promise<Access> {
    const projects: string[] = [];
    let after: string | undefined;
    for (;;) {
      const rows = await tx.project.findMany({
        where: { organizationId: actor.organizationId },
        orderBy: { id: 'asc' },
        take: 1000,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        select: {
          id: true,
          organizationId: true,
          workspaceId: true,
          departmentId: true,
          ownerMembershipId: true,
          visibility: true,
          deletedAt: true,
          members: { where: { membershipId: actor.membershipId }, select: { id: true } },
        },
      });
      for (const row of rows) {
        const resource = projectResource(row);
        if (
          canReadProject(actor.principal, row, row.members.length > 0) &&
          can(actor.principal, 'ai.use', resource)
        )
          projects.push(row.id);
      }
      if (rows.length < 1000) break;
      after = rows[rows.length - 1]!.id;
    }
    const knowledge = (departmentId: string | null): boolean => {
      const resource = departmentResource(actor.organizationId, departmentId);
      return (
        can(actor.principal, 'knowledge.read', resource) && can(actor.principal, 'ai.use', resource)
      );
    };
    const departments = (
      await tx.department.findMany({
        where: { organizationId: actor.organizationId },
        select: { id: true },
      })
    )
      .map((d) => d.id)
      .filter((id) => knowledge(id));
    return { projects, departments, organization: knowledge(null) };
  }

  /**
   * Searches the caller's index. The caller's access is part of the vector query itself (organization-level
   * knowledge, readable departments, readable projects with `ai.use`), so ranking and the limit only ever see sources
   * they may use: restricted sources can neither crowd readable ones out nor be detected through counts. Every hit is
   * then re-checked with the owning module (task-level and document-state rules). If that drops too many, the next,
   * larger round runs. Nothing is returned about what was filtered.
   */
  async search(actor: Actor, question: string, projectId?: string): Promise<RetrievalHit[]> {
    const q = await this.gateway.embed({
      orgId: actor.organizationId,
      actorId: actor.userId,
      purpose: 'assistant.retrieval',
      input: [question],
      correlationId: actor.correlationId ?? null,
    });
    try {
      await this.processQueue(actor);
    } catch (error) {
      this.logger.warn(`retrieval index not refreshed: ${String(error)}`);
    }
    return this.readableNearest(actor, vectorLiteral(q.vectors[0] ?? []), MAX_HITS, projectId);
  }

  /**
   * Semantic candidates for global search (ASSIST-11): the same permission-scoped vector query and per-hit owning
   * module re-check as {@link search}, but at most ONE embedding call (the query; the index queue is left to the
   * background runner) and none at all when the organization has no vectors yet. The query embedding is cached
   * in process (a hit costs no AI call and no budget); a cache miss counts against the caller's per-minute semantic
   * limit, and over it the answer is empty (keyword only). Gateway errors (AI off, budget, outage) propagate: the
   * caller falls back to keyword search.
   */
  async semantic(actor: Actor, question: string, max: number): Promise<RetrievalHit[]> {
    const indexed = await this.tenant(
      actor,
      (tx) => tx.$queryRaw<{ model: string }[]>`
        SELECT "model" FROM "embeddings" WHERE "organization_id" = ${actor.organizationId}::uuid LIMIT 1`,
    );
    const model = indexed[0]?.model;
    if (model === undefined) return [];
    let vector = this.queryCache.get(model, question);
    if (!vector) {
      const allowed = await this.limits.hit(
        `search:semantic:${actor.userId}:${actor.organizationId}`,
        SEMANTIC_SEARCHES_PER_MINUTE,
        60_000,
      );
      if (!allowed.allowed) return [];
      const q = await this.gateway.embed({
        orgId: actor.organizationId,
        actorId: actor.userId,
        purpose: 'assistant.retrieval',
        input: [question],
        correlationId: actor.correlationId ?? null,
      });
      vector = q.vectors[0] ?? [];
      if (vector.length > 0) this.queryCache.set(q.model, question, vector);
    }
    return this.readableNearest(actor, vectorLiteral(vector), max, undefined, SEMANTIC_MIN_SCORE);
  }

  private readableNearest(
    actor: Actor,
    vec: string,
    max: number,
    projectId?: string,
    minScore = -Infinity,
  ): Promise<RetrievalHit[]> {
    return this.tenant(actor, async (tx) => {
      const access = await this.access(tx, actor);
      if (projectId && !access.projects.includes(projectId)) return [];
      let hits: RetrievalHit[] = [];
      for (const limit of ROUNDS) {
        const rows = await nearest(tx, actor.organizationId, vec, access, projectId, limit);
        hits = [];
        const seen = new Set<string>();
        for (const r of rows) {
          if (Number(r.score) < minScore) return hits; // rows are sorted by score: the rest score lower
          const key = `${r.source_type}:${r.source_id}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (!(await this.mayRead(tx, actor, r.source_type, r.source_id))) continue;
          hits.push({
            sourceType: r.source_type,
            sourceId: r.source_id,
            title: r.title,
            snippet: r.content.slice(0, 1200),
            score: Number(r.score),
          });
          if (hits.length >= max) return hits;
        }
        if (rows.length < limit) break; // the whole readable index has been seen
      }
      return hits;
    });
  }
}

/**
 * The nearest chunks of one organization (and project). `embeddings_vector_idx` is one HNSW index over every
 * organization, and HNSW filters after the graph walk: with the default `ef_search` a small organization in a large
 * database could get nothing back. Iterative scans (pgvector >= 0.8) keep walking until enough rows pass the filter;
 * if the index still returns fewer than wanted, an exact scan over the organization's own rows (through the
 * organization-prefixed unique index) decides. Relaxed order is re-sorted by score.
 */
let iterative: Promise<boolean> | undefined;
/**
 * Whether the installed pgvector has iterative scans (0.8+). A database created on an older image keeps its version
 * until `ALTER EXTENSION vector UPDATE` (a superuser step); setting the parameter there would fail every query, so
 * such a database uses the exact-scan fallback only. Checked once per process.
 */
function iterativeScans(tx: Tx): Promise<boolean> {
  iterative ??= tx.$queryRaw<{ v: string }[]>`
      SELECT extversion AS v FROM pg_extension WHERE extname = 'vector'`.then((r) => {
    const [major = 0, minor = 0] = (r[0]?.v ?? '0.0').split('.').map(Number);
    return major > 0 || minor >= 8;
  });
  iterative.catch(() => {
    iterative = undefined; // a failed check is retried by the next query
  });
  return iterative;
}

/** What the caller may use the assistant on (see {@link AiRetrievalService.access}). */
interface Access {
  projects: string[];
  departments: string[];
  /** Organization-level knowledge (documents without a department). */
  organization: boolean;
}

async function nearest(
  tx: Tx,
  orgId: string,
  vec: string,
  access: Access,
  projectId: string | undefined,
  limit: number,
): Promise<Candidate[]> {
  // The access filter is part of the query: it applies before ordering and before the limit.
  const scope = Prisma.sql`"organization_id" = ${orgId}::uuid
    AND (
      ("source_type" = 'knowledge_document'
        AND (("department_id" IS NULL AND ${access.organization}::boolean)
             OR "department_id" = ANY(${access.departments}::uuid[])))
      OR ("source_type" IN ('task', 'project') AND "project_id" = ANY(${access.projects}::uuid[]))
    )
    ${projectId ? Prisma.sql`AND "project_id" = ${projectId}::uuid` : Prisma.empty}`;
  const query = () =>
    tx.$queryRaw<Candidate[]>(Prisma.sql`
      SELECT "source_type", "source_id", "title", "content", 1 - ("embedding" <=> ${vec}::vector) AS score
        FROM "embeddings"
       WHERE ${scope}
       ORDER BY "embedding" <=> ${vec}::vector LIMIT ${limit}`);
  if (await iterativeScans(tx)) {
    await tx.$executeRawUnsafe(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
    await tx.$executeRawUnsafe(`SET LOCAL hnsw.ef_search = ${HNSW_EF_SEARCH}`);
  }
  let rows = await query();
  if (rows.length < limit) {
    // The index returned fewer than wanted: if the caller's slice holds more, an exact scan decides.
    const counted = await tx.$queryRaw<{ n: bigint }[]>(
      Prisma.sql`SELECT count(*) AS n FROM "embeddings" WHERE ${scope}`,
    );
    if (Number(counted[0]?.n ?? 0) > rows.length) {
      await tx.$executeRawUnsafe(`SET LOCAL enable_indexscan = off`);
      rows = await query();
      await tx.$executeRawUnsafe(`SET LOCAL enable_indexscan = on`);
    }
  }
  return [...rows].sort((x, y) => Number(y.score) - Number(x.score));
}

export interface IndexContext {
  orgId: string;
  /** The user whose request triggers indexing, or null for the background indexer. */
  actorId: string | null;
  correlationId: string | null;
}

interface Candidate {
  source_type: SourceType;
  source_id: string;
  title: string;
  content: string;
  score: number;
}
