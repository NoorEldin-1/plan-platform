export type SearchDocumentKind = 'document' | 'article';
export type SearchDocumentStatus = 'draft' | 'in_review' | 'published' | 'archived';

/** One searchable knowledge record. `organizationId` is mandatory: every adapter refuses a mismatching tenant. */
export interface SearchDocument {
  id: string;
  organizationId: string;
  kind: SearchDocumentKind;
  title: string;
  bodyText: string;
  departmentId: string | null;
  folderId: string | null;
  status: SearchDocumentStatus;
  authorMembershipId: string;
  reviewerMembershipId: string | null;
  updatedAt: Date;
}

/** Departments a permission reaches: everywhere ('all') or only inside the listed departments. */
export type DepartmentReach = 'all' | { departmentIds: readonly string[] };

/**
 * The caller's visibility, computed from the live principal at query time (never stored in the index):
 * a record is visible when the caller may read its scope AND (it is published, or the caller authored / reviews
 * it, or the caller may manage its scope). Mirrors the knowledge module's per-record rule.
 */
export interface SearchVisibility {
  membershipId: string;
  read: DepartmentReach;
  manage: DepartmentReach;
}

export interface SearchQueryArgs {
  /** Mandatory tenant filter. */
  organizationId: string;
  /** Mandatory visibility filter. */
  visibility: SearchVisibility;
  q: string;
  kind?: SearchDocumentKind;
  limit: number;
}

export interface SearchHit {
  id: string;
  rank: number;
  /** Matched fragment with `<<` / `>>` around matched terms. */
  snippet: string;
}

export interface SearchAdapter {
  readonly name: 'postgres' | 'meilisearch';
  /**
   * Per-tenant "ready" marker: true only after a COMPLETE build succeeded. Callers must answer from this adapter only
   * while it is ready (the API uses PostgreSQL otherwise) and builders resume the full build while it is not.
   */
  isReady(organizationId: string): Promise<boolean>;
  markReady(organizationId: string): Promise<void>;
  markNotReady(organizationId: string): Promise<void>;
  /** Creates the tenant's index when missing; `created` tells the worker a backfill is due. */
  ensureIndex(organizationId: string): Promise<{ created: boolean }>;
  /** Idempotent upsert by id. */
  index(organizationId: string, docs: readonly SearchDocument[]): Promise<void>;
  /** Idempotent delete by id (unknown ids are fine). */
  delete(organizationId: string, ids: readonly string[]): Promise<void>;
  /** Makes the tenant's index hold exactly `docs`: upserts them and removes everything else. */
  reconcile(organizationId: string, docs: readonly SearchDocument[]): Promise<void>;
  /** Candidates only: callers MUST re-check each hit against the permission service before returning it. */
  query(args: SearchQueryArgs): Promise<SearchHit[]>;
}

export class SearchIndexMissingError extends Error {
  override readonly name = 'SearchIndexMissingError';
}

export class SearchTenantMismatchError extends Error {
  override readonly name = 'SearchTenantMismatchError';
}

export class SearchConfigError extends Error {
  override readonly name = 'SearchConfigError';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string): boolean => UUID.test(v);
export function assertUuid(v: string, what: string): string {
  if (!UUID.test(v)) throw new TypeError(`${what} must be a UUID`);
  return v.toLowerCase();
}

export function assertSameTenant(organizationId: string, docs: readonly SearchDocument[]): void {
  for (const d of docs)
    if (d.organizationId.toLowerCase() !== organizationId.toLowerCase())
      throw new SearchTenantMismatchError(
        `document ${d.id} belongs to another organization than the index being written`,
      );
}
