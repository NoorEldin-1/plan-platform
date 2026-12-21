import { describe, expect, it } from 'vitest';
import { normalizeQueryText, QueryEmbeddingCache } from './query-embedding-cache.js';

describe('QueryEmbeddingCache', () => {
  it('returns a stored vector for the same model and normalized text', () => {
    const c = new QueryEmbeddingCache();
    c.set('m', 'Leave  Requests ', [1, 2]);
    expect(c.get('m', 'leave requests')).toEqual([1, 2]);
    expect(c.get('other-model', 'leave requests')).toBeUndefined();
    expect(normalizeQueryText('  A   b ')).toBe('a b');
  });

  it('expires entries after the TTL', () => {
    let now = 0;
    const c = new QueryEmbeddingCache(10, 1000, () => now);
    c.set('m', 'q', [1]);
    now = 999;
    expect(c.get('m', 'q')).toEqual([1]);
    now = 2000;
    expect(c.get('m', 'q')).toBeUndefined();
    expect(c.size).toBe(0);
  });

  it('evicts the least recently used entry beyond the bound', () => {
    const c = new QueryEmbeddingCache(2);
    c.set('m', 'a', [1]);
    c.set('m', 'b', [2]);
    expect(c.get('m', 'a')).toEqual([1]); // a is now the most recent
    c.set('m', 'c', [3]);
    expect(c.size).toBe(2);
    expect(c.get('m', 'b')).toBeUndefined();
    expect(c.get('m', 'a')).toEqual([1]);
    expect(c.get('m', 'c')).toEqual([3]);
  });
});
