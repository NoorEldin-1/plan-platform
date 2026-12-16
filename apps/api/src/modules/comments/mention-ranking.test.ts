import { describe, expect, it } from 'vitest';
import { rankMentionCandidates } from './mention-ranking.js';

const people = ['Admin', 'Ali Salama', 'Autoaimagix', 'Hala', 'Mohamed Auto'].map(
  (displayName) => ({
    displayName,
  }),
);

describe('rankMentionCandidates', () => {
  it('puts name matches before e-mail-only matches', () => {
    expect(rankMentionCandidates('auto', people).map((p) => p.displayName)).toEqual([
      'Autoaimagix',
      'Mohamed Auto',
      'Admin',
      'Ali Salama',
      'Hala',
    ]);
  });

  it('keeps the original order without a query', () => {
    expect(rankMentionCandidates('', people)).toEqual(people);
    expect(rankMentionCandidates(undefined, people)).toEqual(people);
  });
});
