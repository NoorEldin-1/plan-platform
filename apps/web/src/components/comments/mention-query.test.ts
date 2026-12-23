import { describe, expect, it } from 'vitest';
import { isLatestAnswer, isNameLike, stillFitting } from './mention-query';

describe('isLatestAnswer', () => {
  it('drops a late answer to an older mention query', () => {
    expect(isLatestAnswer('Autoa', 'Autoa')).toBe(true);
    expect(isLatestAnswer('', 'Autoa')).toBe(false);
    expect(isLatestAnswer('Aut', 'Autoa')).toBe(false);
    expect(isLatestAnswer(undefined, 'Autoa')).toBe(true);
  });
});

describe('a name with spaces', () => {
  const people = [{ displayName: 'Sara Ali' }, { displayName: 'Sara Omar' }];
  it('keeps the people who fit, and nobody for a sentence', () => {
    expect(stillFitting(people, 'Sar')).toEqual(people);
    expect(stillFitting(people, 'sara ')).toEqual(people);
    expect(stillFitting(people, 'Sara om')).toEqual([people[1]]);
    expect(stillFitting(people, 'Sara thanks')).toEqual([]);
    expect(stillFitting(people, ' Sara')).toEqual([]);
  });
  it('is short', () => {
    expect(isNameLike('Mohamed Abd El Rahman')).toBe(true);
    expect(isNameLike('Sara can you look at')).toBe(false);
    expect(isNameLike(' 5 pm')).toBe(false);
  });
});
