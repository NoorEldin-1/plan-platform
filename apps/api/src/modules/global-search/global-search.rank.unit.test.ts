import { describe, expect, it } from 'vitest';
import { fuseHybrid, rrfMerge, SEMANTIC_ONLY_MIN_SCORE } from './global-search.rank.js';

describe('rrfMerge', () => {
  it('ranks ids found by both lists first, keyword order breaking ties', () => {
    expect(
      rrfMerge([
        ['a', 'b', 'c'],
        ['c', 'd'],
      ]),
    ).toEqual(['c', 'a', 'b', 'd']);
  });

  it('keeps a single list as is and ignores duplicates inside a list', () => {
    expect(rrfMerge([['x', 'y', 'x'], []])).toEqual(['x', 'y']);
    expect(rrfMerge([[], ['s1', 's2']])).toEqual(['s1', 's2']);
  });
});

describe('fuseHybrid', () => {
  it('drops a weak semantic-only hit and keeps a strong one', () => {
    const merged = fuseHybrid(
      ['k1'],
      [
        { id: 'strong', score: SEMANTIC_ONLY_MIN_SCORE.project + 0.1 },
        { id: 'weak', score: SEMANTIC_ONLY_MIN_SCORE.project - 0.1 },
      ],
      SEMANTIC_ONLY_MIN_SCORE.project,
    );
    expect(merged).toEqual(['k1', 'strong']);
  });

  it('never drops a keyword hit, whatever its semantic score', () => {
    expect(fuseHybrid(['k1', 'k2'], [{ id: 'k2', score: 0.31 }], 0.9)).toEqual(['k2', 'k1']);
    expect(fuseHybrid(['k1'], [], 0.9)).toEqual(['k1']);
  });

  it('is stricter for projects than for tasks and articles', () => {
    expect(SEMANTIC_ONLY_MIN_SCORE.project).toBeGreaterThan(SEMANTIC_ONLY_MIN_SCORE.task);
    expect(SEMANTIC_ONLY_MIN_SCORE.task).toBeGreaterThanOrEqual(0.5);
  });
});
