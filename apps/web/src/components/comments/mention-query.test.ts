import { describe, expect, it } from 'vitest';
import { isLatestAnswer } from './mention-query';

describe('isLatestAnswer', () => {
  it('drops a late answer to an older mention query', () => {
    expect(isLatestAnswer('Autoa', 'Autoa')).toBe(true);
    expect(isLatestAnswer('', 'Autoa')).toBe(false);
    expect(isLatestAnswer('Aut', 'Autoa')).toBe(false);
    expect(isLatestAnswer(undefined, 'Autoa')).toBe(true);
  });
});
