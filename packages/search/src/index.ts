export const packageName = '@plan/search' as const;

export { loadMeilisearchConfig, type MeilisearchConfig } from './config.js';
export {
  MeilisearchAdapter,
  MeilisearchError,
  buildFilter,
  indexUid,
  readyUid,
} from './meilisearch.js';
export type { MeilisearchOptions } from './meilisearch.js';
export {
  MIN_STEM,
  normalizeText,
  normalizedSql,
  searchTerms,
  stemToken,
  tokenize,
} from './normalize.js';
export { PostgresSearchAdapter, type SqlRunner } from './postgres.js';
export {
  SearchConfigError,
  SearchIndexMissingError,
  SearchTenantMismatchError,
  assertSameTenant,
  isUuid,
  type DepartmentReach,
  type SearchAdapter,
  type SearchDocument,
  type SearchDocumentKind,
  type SearchDocumentStatus,
  type SearchHit,
  type SearchQueryArgs,
  type SearchVisibility,
} from './types.js';
