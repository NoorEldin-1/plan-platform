import { SearchConfigError } from './types.js';

export interface MeilisearchConfig {
  url: string;
  apiKey: string | undefined;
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
  return { url: url.toString().replace(/\/+$/, ''), apiKey };
}
