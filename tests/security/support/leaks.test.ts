import { describe, expect, it } from 'vitest';
import { leakedIds } from './leaks.js';

const A1 = '11111111-1111-4111-8111-111111111111';
const A2 = '22222222-2222-4222-8222-222222222222';
const B1 = '33333333-3333-4333-8333-333333333333';

describe('leakedIds', () => {
  it('reports tenant ids that were not in the request, case-insensitively and once', () => {
    const text = JSON.stringify({ a: A1.toUpperCase(), b: [A2, A2], c: B1 });
    expect(leakedIds(text, new Set([A1, A2]), `/x/${A1}`)).toEqual([A2]);
  });

  it('is empty for an answer without tenant ids', () => {
    expect(leakedIds(`{"id":"${B1}"}`, new Set([A1]), '')).toEqual([]);
  });
});
