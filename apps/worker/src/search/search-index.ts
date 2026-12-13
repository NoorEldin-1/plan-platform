import type { PrismaClient } from '@plan/database';
import type { SearchAdapter, SearchDocument } from '@plan/search';
import type { WorkerFeatureFlags } from '../feature-flags.js';
import type { EventHandler } from '../handlers/registry.js';
import type { Logger } from '../logger.js';
import { inTenant } from '../tenant.js';

export const FLAGS_EVENT = 'tenant.feature_flags.updated';

/** Content changes: re-sync one document (its CURRENT database state, never the event payload). */
export const SEARCH_CONTENT_EVENTS = [
  'knowledge.document.created',
  'knowledge.document.updated',
  'knowledge.document.submit',
  'knowledge.document.review',
  'knowledge.document.archive',
  'knowledge.document.revise',
] as const;

/**
 * Membership, role, grant and department changes: refresh the whole tenant index from the database. (Query-time
 * visibility already follows the live principal, so this only keeps stored attributes honest and heals drift.)
 */
export const SEARCH_ACCESS_EVENTS = [
  'member.updated',
  'member.suspended',
  'member.reactivated',
  'member.removed',
  'member.grant_created',
  'member.grant_revoked',
  'role.updated',
  'role.deleted',
  'department.updated',
  'department.deleted',
  // A tenant switching the flag: build (or refresh) its index in full; Postgres answers until it exists.
  FLAGS_EVENT,
] as const;

export interface SearchIndexHandlerDeps {
  db: PrismaClient;
  adapter: SearchAdapter;
  flags: WorkerFeatureFlags;
  logger?: Logger;
}

type Row = {
  id: string;
  organizationId: string;
  kind: string;
  title: string;
  bodyText: string;
  departmentId: string | null;
  folderId: string | null;
  status: string;
  authorMembershipId: string;
  reviewerMembershipId: string | null;
  updatedAt: Date;
};

export const toSearchDocument = (r: Row): SearchDocument => ({
  id: r.id,
  organizationId: r.organizationId,
  kind: r.kind === 'article' ? 'article' : 'document',
  title: r.title,
  bodyText: r.bodyText,
  departmentId: r.departmentId,
  folderId: r.folderId,
  status: r.status as SearchDocument['status'],
  authorMembershipId: r.authorMembershipId,
  reviewerMembershipId: r.reviewerMembershipId,
  updatedAt: r.updatedAt,
});

/**
 * Keeps the optional Meilisearch index in step with the database (task 4.5). Runs only for tenants whose flag
 * `search.meilisearch` is on. Idempotent on every axis: it always writes the row as it is NOW (so duplicate,
 * reordered or replayed events converge), and a missing row is a delete. A freshly created index is backfilled in full.
 */
export function createSearchIndexHandler(deps: SearchIndexHandlerDeps): EventHandler {
  const { db, adapter, flags, logger } = deps;
  const content = new Set<string>(SEARCH_CONTENT_EVENTS);

  /**
   * Full build, resumable and safe to run concurrently (every step is an idempotent upsert / delete of the
   * database state). The ready marker is set only after it succeeds, so a failed or interrupted build is simply
   * redone by the next event. Writes made by single-row syncs while the snapshot was being taken are re-applied in
   * a second pass (rows changed since the snapshot; ids deleted since the snapshot are removed again).
   */
  const reindexAll = async (organizationId: string): Promise<number> => {
    const startedAt = new Date(Date.now() - 5000);
    const rows = await inTenant(db, organizationId, (tx) =>
      tx.knowledgeDocument.findMany({ where: { organizationId } }),
    );
    await adapter.reconcile(organizationId, rows.map(toSearchDocument));
    const fresh = await inTenant(db, organizationId, async (tx) => ({
      changed: await tx.knowledgeDocument.findMany({
        where: { organizationId, updatedAt: { gte: startedAt } },
      }),
      ids: (
        await tx.knowledgeDocument.findMany({ where: { organizationId }, select: { id: true } })
      ).map((r) => r.id),
    }));
    if (fresh.changed.length)
      await adapter.index(organizationId, fresh.changed.map(toSearchDocument));
    const live = new Set(fresh.ids);
    const gone = rows.map((r) => r.id).filter((id) => !live.has(id));
    if (gone.length) await adapter.delete(organizationId, gone);
    await adapter.markReady(organizationId);
    return rows.length;
  };

  return {
    name: 'search-index',
    eventTypes: [...SEARCH_CONTENT_EVENTS, ...SEARCH_ACCESS_EVENTS],
    async handle(event) {
      const org = event.organizationId;
      if (!(await flags.isEnabled(org, 'search.meilisearch'))) return;
      // The flag was switched on: the index may be stale from an earlier period, so rebuild it from scratch
      // (Postgres answers until the marker is back). Other flag changes are irrelevant here.
      if (event.eventType === FLAGS_EVENT) {
        const changes = ((event.payload ?? {}) as { changes?: Record<string, { to?: boolean }> })
          .changes;
        if (changes?.['search.meilisearch']?.to !== true) return;
        await adapter.markNotReady(org);
      }
      await adapter.ensureIndex(org);
      const ready = await adapter.isReady(org);
      if (!ready || !content.has(event.eventType) || !event.resourceId) {
        const n = await reindexAll(org);
        logger?.info('search index rebuilt', {
          eventId: event.id,
          organizationId: org,
          documents: n,
        });
        return;
      }
      const id = event.resourceId;
      const row = await inTenant(db, org, (tx) =>
        tx.knowledgeDocument.findFirst({ where: { organizationId: org, id } }),
      );
      if (row) await adapter.index(org, [toSearchDocument(row)]);
      else await adapter.delete(org, [id]);
    },
  };
}
