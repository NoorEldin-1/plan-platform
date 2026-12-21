/** Entries kept by the query embedding cache. */
export const QUERY_EMBEDDING_CACHE_MAX = 1000;
/** How long a cached query embedding is reused. */
export const QUERY_EMBEDDING_CACHE_TTL_MS = 10 * 60_000;

/** Cache key text: the query with its case and spacing normalized (what the model sees is the same meaning). */
export function normalizeQueryText(text: string): string {
  return text.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * In-process LRU of query embeddings, keyed by (embedding model, normalized query text) only: the embedding of a
 * piece of text is not tenant data, and the key never holds a user or organization id. A hit costs no AI call and no
 * budget. Entries expire after the TTL; the least recently used entry is evicted beyond the size bound.
 */
export class QueryEmbeddingCache {
  private readonly entries = new Map<string, { vector: number[]; expiresAt: number }>();

  constructor(
    private readonly max = QUERY_EMBEDDING_CACHE_MAX,
    private readonly ttlMs = QUERY_EMBEDDING_CACHE_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  private static key(model: string, text: string): string {
    return `${model}\u0000${normalizeQueryText(text)}`;
  }

  get(model: string, text: string): number[] | undefined {
    const key = QueryEmbeddingCache.key(model, text);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    if (entry.expiresAt <= this.now()) return undefined;
    this.entries.set(key, entry); // most recently used goes last
    return entry.vector;
  }

  set(model: string, text: string, vector: number[]): void {
    const key = QueryEmbeddingCache.key(model, text);
    this.entries.delete(key);
    this.entries.set(key, { vector, expiresAt: this.now() + this.ttlMs });
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
