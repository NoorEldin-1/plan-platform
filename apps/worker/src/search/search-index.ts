import type { PrismaClient } from '@plan/database';
import type { SearchAdapter, SearchDocument } from '@plan/search';
import type { WorkerFeatureFlags } from '../feature-flags.js';
import type { EventHandler } from '../handlers/registry.js';
import type { Logger } from '../logger.js';
import { inTenant } from '../tenant.js';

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
  'tenant.feature_flags.updated',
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

  const reindexAll = async (organizationId: string): Promise<number> => {
    const rows = await inTenant(db, organizationId, (tx) =>
      tx.knowledgeDocument.findMany({ where: { organizationId } }),
    );
    await adapter.reconcile(organizationId, rows.map(toSearchDocument));
    return rows.length;
  };

  return {
    name: 'search-index',
    eventTypes: [...SEARCH_CONTENT_EVENTS, ...SEARCH_ACCESS_EVENTS],
    async handle(event) {
      const org = event.organizationId;
      if (!(await flags.isEnabled(org, 'search.meilisearch'))) return;
      const { created } = await adapter.ensureIndex(org);
      if (created || !content.has(event.eventType) || !event.resourceId) {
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
