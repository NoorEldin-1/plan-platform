import { createHash } from 'node:crypto';
import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { EMBEDDING_DIMENSION } from '@plan/ai-sdk';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { DB } from '../../database/database.module.js';
import { AiGatewayService } from '../ai-gateway/index.js';
import { KnowledgeService } from '../knowledge/index.js';
import type { Actor } from '../organizations/actor.js';
import { ProjectsService } from '../projects/index.js';
import { TasksService } from '../tasks/index.js';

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
const CANDIDATES = 40;
/** HNSW candidate list per scan step (see {@link nearest}). */
const HNSW_EF_SEARCH = 200;
export const MAX_HITS = 6;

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
  ) {}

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
  async processQueue(actor: Actor, limit = INDEX_BATCH): Promise<number> {
    const queued = await this.tenant(actor, (tx) =>
      tx.aiIndexQueue.findMany({
        where: { organizationId: actor.organizationId },
        orderBy: { enqueuedAt: 'asc' },
        take: limit,
      }),
    );
    let done = 0;
    for (const q of queued) {
      const type = q.sourceType as SourceType;
      const plan = await this.tenant(actor, async (tx) => {
        const doc = await this.source(tx, actor.organizationId, type, q.sourceId);
        const chunks = doc ? chunkText(doc.text) : [];
        const existing = await tx.$queryRaw<{ content_hash: string }[]>`
          SELECT "content_hash" FROM "embeddings"
           WHERE "organization_id" = ${actor.organizationId}::uuid AND "source_type" = ${type}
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
          orgId: actor.organizationId,
          actorId: actor.userId,
          purpose: 'assistant.index',
          input: plan.chunks,
          correlationId: actor.correlationId ?? null,
        });
        vectors = res.vectors;
        model = res.model;
      }
      await this.tenant(actor, async (tx) => {
        if (!plan.same) {
          await tx.$executeRaw`
            DELETE FROM "embeddings" WHERE "organization_id" = ${actor.organizationId}::uuid
               AND "source_type" = ${type} AND "source_id" = ${q.sourceId}::uuid`;
          for (const [i, chunk] of plan.chunks.entries()) {
            const doc = plan.doc!;
            await tx.$executeRaw`
              INSERT INTO "embeddings" ("organization_id", "source_type", "source_id", "chunk_index", "project_id",
                                        "department_id", "title", "content", "content_hash", "embedding", "model")
              VALUES (${actor.organizationId}::uuid, ${type}, ${q.sourceId}::uuid, ${i}, ${doc.projectId}::uuid,
                      ${doc.departmentId}::uuid, ${doc.title.slice(0, 500)}, ${chunk},
                      ${sha256(`${doc.title}\n${chunk}`)}, ${vectorLiteral(vectors[i] ?? [])}::vector, ${model})`;
          }
        }
        await tx.aiIndexQueue.deleteMany({
          where: {
            organizationId: actor.organizationId,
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
   * Indexes what is queued (best effort: an unavailable model or an exhausted budget leaves the queue for later),
   * then searches. Only hits the caller may read are returned, best first, at most {@link MAX_HITS} sources.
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
    const vec = vectorLiteral(q.vectors[0] ?? []);
    return this.tenant(actor, async (tx) => {
      const rows = await nearest(tx, actor.organizationId, vec, projectId);
      const hits: RetrievalHit[] = [];
      const seen = new Set<string>();
      for (const r of rows) {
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
        if (hits.length >= MAX_HITS) break;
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
async function nearest(
  tx: Tx,
  orgId: string,
  vec: string,
  projectId: string | undefined,
): Promise<Candidate[]> {
  const query = () =>
    projectId
      ? tx.$queryRaw<Candidate[]>`
          SELECT "source_type", "source_id", "title", "content", 1 - ("embedding" <=> ${vec}::vector) AS score
            FROM "embeddings"
           WHERE "organization_id" = ${orgId}::uuid AND "project_id" = ${projectId}::uuid
           ORDER BY "embedding" <=> ${vec}::vector LIMIT ${CANDIDATES}`
      : tx.$queryRaw<Candidate[]>`
          SELECT "source_type", "source_id", "title", "content", 1 - ("embedding" <=> ${vec}::vector) AS score
            FROM "embeddings"
           WHERE "organization_id" = ${orgId}::uuid
           ORDER BY "embedding" <=> ${vec}::vector LIMIT ${CANDIDATES}`;
  await tx.$executeRawUnsafe(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
  await tx.$executeRawUnsafe(`SET LOCAL hnsw.ef_search = ${HNSW_EF_SEARCH}`);
  let rows = await query();
  if (rows.length < CANDIDATES) {
    const counted = await tx.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM "embeddings" WHERE "organization_id" = ${orgId}::uuid`;
    if (Number(counted[0]?.n ?? 0) > rows.length) {
      await tx.$executeRawUnsafe(`SET LOCAL enable_indexscan = off`);
      rows = await query();
      await tx.$executeRawUnsafe(`SET LOCAL enable_indexscan = on`);
    }
  }
  return [...rows].sort((x, y) => Number(y.score) - Number(x.score));
}

interface Candidate {
  source_type: SourceType;
  source_id: string;
  title: string;
  content: string;
  score: number;
}
