import { SearchConfigError } from './types.js';

export interface MeilisearchConfig {
  url: string;
  /** Admin key (index writes): the worker. */
  apiKey: string | undefined;
  /** Search-only key for the API (falls back to the admin key when unset). */
  searchKey: string | undefined;
}

/**
 * `MEILISEARCH_URL` (+ `MEILISEARCH_API_KEY`). Null when Meilisearch is not configured: the flag
 * `search.meilisearch` then has no effect and Postgres full-text search answers. In production a key is mandatory.
 */
export function loadMeilisearchConfig(
  env: NodeJS.ProcessEnv = process.env,
): MeilisearchConfig | null {
  const raw = env.MEILISEARCH_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SearchConfigError('MEILISEARCH_URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:')
    throw new SearchConfigError('MEILISEARCH_URL must be http(s)');
  const apiKey = env.MEILISEARCH_API_KEY?.trim() || undefined;
  if (env.NODE_ENV === 'production' && !apiKey)
    throw new SearchConfigError('MEILISEARCH_API_KEY is required in production');
  const searchKey = env.MEILISEARCH_SEARCH_KEY?.trim() || undefined;
  return { url: url.toString().replace(/\/+$/, ''), apiKey, searchKey };
}
