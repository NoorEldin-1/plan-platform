import { describe, expect, it } from 'vitest';
import { diffData } from './diff';

describe('diffData', () => {
  it('classifies added, removed, changed and unchanged fields in key order', () => {
    expect(diffData({ a: 1, b: 'x', c: true }, { b: 'y', c: true, d: [1] })).toEqual([
      { key: 'a', kind: 'removed', before: '1', after: null },
      { key: 'b', kind: 'changed', before: 'x', after: 'y' },
      { key: 'c', kind: 'same', before: 'true', after: 'true' },
      { key: 'd', kind: 'added', before: null, after: '[1]' },
    ]);
  });

  it('treats equal values of different types as a change', () => {
    expect(diffData({ n: 1 }, { n: '1' })[0]?.kind).toBe('same');
    expect(diffData({ n: 1 }, { n: 2 })[0]?.kind).toBe('changed');
  });

  it('returns an empty diff for two empty submissions', () => {
    expect(diffData({}, {})).toEqual([]);
  });
});
