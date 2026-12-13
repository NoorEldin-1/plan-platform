import { describe, expect, it } from 'vitest';
import {
  budgetPeriodStart,
  costMicros,
  estimateChatTokens,
  estimateEmbedTokens,
  estimateTextTokens,
  exceededBudget,
} from './budget.js';
import { CircuitBreaker } from './circuit-breaker.js';

describe('budget math', () => {
  it('estimates tokens conservatively', () => {
    expect(estimateTextTokens('')).toBe(0);
    expect(estimateTextTokens('abcd')).toBe(2);
    expect(estimateTextTokens('abcde')).toBe(3);
    expect(estimateChatTokens([{ role: 'user', content: 'abcd' }], 100)).toBe(2 + 4 + 100);
    expect(estimateEmbedTokens(['abcd', ''])).toBe(2);
  });

  it('rounds cost up and never charges free providers', () => {
    expect(costMicros(1000, 2000)).toBe(2000);
    expect(costMicros(1, 2000)).toBe(2);
    expect(costMicros(1, 1)).toBe(1);
    expect(costMicros(0, 2000)).toBe(0);
    expect(costMicros(5000, 0)).toBe(0);
  });

  it('uses the UTC calendar month as the budget period', () => {
    expect(budgetPeriodStart(new Date('2026-12-31T23:59:59Z')).toISOString()).toBe(
      '2026-12-01T00:00:00.000Z',
    );
    expect(budgetPeriodStart(new Date('2027-01-01T00:00:00Z')).toISOString()).toBe(
      '2027-01-01T00:00:00.000Z',
    );
  });

  it('allows a reservation that lands exactly on the budget, refuses one token more', () => {
    const base = {
      usedTokens: 900,
      usedCostMicros: 0,
      reserveCostMicros: 0,
      tokenBudget: 1000,
      costBudgetMicros: null,
    };
    expect(exceededBudget({ ...base, reserveTokens: 100 })).toBeNull();
    expect(exceededBudget({ ...base, reserveTokens: 101 })).toBe('tokens');
    expect(exceededBudget({ ...base, reserveTokens: 10_000, tokenBudget: null })).toBeNull();
    expect(
      exceededBudget({
        ...base,
        reserveTokens: 1,
        usedCostMicros: 50,
        reserveCostMicros: 51,
        costBudgetMicros: 100,
      }),
    ).toBe('cost');
    expect(exceededBudget({ ...base, reserveTokens: 0, tokenBudget: 0 })).toBe('tokens');
  });
});

describe('circuit breaker', () => {
  it('opens after the threshold, lets one trial through after the cooldown, closes on success', () => {
    let now = 0;
    const b = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 1000, clock: () => now });
    expect(b.tryAcquire()).toBe(true);
    b.onFailure();
    expect(b.state()).toBe('closed');
    b.onFailure();
    expect(b.state()).toBe('open');
    expect(b.tryAcquire()).toBe(false);
    now = 1000;
    expect(b.state()).toBe('half_open');
    expect(b.tryAcquire()).toBe(true);
    expect(b.tryAcquire()).toBe(false); // only one trial
    b.onSuccess();
    expect(b.state()).toBe('closed');
    expect(b.tryAcquire()).toBe(true);
  });

  it('re-opens when the half-open trial fails; a success resets the failure count', () => {
    let now = 0;
    const b = new CircuitBreaker({ failureThreshold: 2, cooldownMs: 10, clock: () => now });
    b.onFailure();
    b.onSuccess();
    b.onFailure();
    expect(b.state()).toBe('closed');
    b.onFailure();
    now = 10;
    expect(b.tryAcquire()).toBe(true);
    b.onFailure();
    expect(b.state()).toBe('open');
    now = 19;
    expect(b.tryAcquire()).toBe(false);
  });

  it('release frees the trial slot without a verdict', () => {
    let now = 0;
    const b = new CircuitBreaker({ failureThreshold: 1, cooldownMs: 5, clock: () => now });
    b.onFailure();
    now = 5;
    expect(b.tryAcquire()).toBe(true);
    b.release();
    expect(b.tryAcquire()).toBe(true);
  });

  it('validates its options', () => {
    expect(() => new CircuitBreaker({ failureThreshold: 0, cooldownMs: 1 })).toThrow();
    expect(() => new CircuitBreaker({ failureThreshold: 1, cooldownMs: -1 })).toThrow();
  });
});
