import { describe, expect, it } from 'vitest';
import { rrfMerge } from './global-search.rank.js';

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
