import { describe, expect, it } from 'vitest';
import { formatMinutes } from './labels';

describe('formatMinutes', () => {
  it.each([
    [0, '0m'],
    [45, '45m'],
    [60, '1h'],
    [90, '1h 30m'],
    [125, '2h 5m'],
  ])('%i -> %s', (n, out) => expect(formatMinutes(n)).toBe(out));
});
