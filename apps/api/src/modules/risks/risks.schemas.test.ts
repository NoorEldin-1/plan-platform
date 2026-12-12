import { describe, expect, it } from 'vitest';
import { logExpenseBody } from '../budgets/budgets.schemas.js';
import { updateRiskBody } from './risks.schemas.js';

// Regression: impossible calendar days used to throw RangeError (-> 500) instead of failing validation (-> 422).
const risk = (dueDate: unknown) => updateRiskBody.safeParse({ expectedVersion: 1, dueDate });
const expense = (incurredOn: unknown) => logExpenseBody.safeParse({ amount: '10.00', incurredOn });

describe('calendar date fields', () => {
  it.each(['2026-13-45', '2026-02-30', '2026-00-10', '9999-99-99'])(
    'rejects %s without throwing',
    (v) => {
      expect(() => risk(v)).not.toThrow();
      expect(risk(v).success).toBe(false);
      expect(() => expense(v)).not.toThrow();
      expect(expense(v).success).toBe(false);
    },
  );

  it('accepts real days including leap day', () => {
    expect(risk('2024-02-29').success).toBe(true);
    expect(risk(null).success).toBe(true);
    expect(expense('2024-02-29').success).toBe(true);
    expect(expense(undefined).success).toBe(true);
  });
});
