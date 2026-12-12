import { z } from 'zod';
import { isMoneyString, parseFraction, parseMoney } from './budgets.math.js';

const money = z
  .string({ error: 'send amounts as decimal strings, e.g. "1250.50"' })
  .trim()
  .refine(isMoneyString, 'must be an exact amount with at most 2 decimals');
const nonNegative = money.refine((v) => !v.startsWith('-'), 'must not be negative');
const version = z.number().int().min(1);

export const budgetSettingsBody = z.strictObject({
  expectedVersion: version.optional(),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'must be a 3-letter currency code')
    .optional(),
  alertThreshold: z
    .string()
    .trim()
    .refine((v) => parseFraction(v) !== null, 'must be a fraction above 0 and up to 1, e.g. "0.8"')
    .optional(),
});
export type BudgetSettingsBody = z.output<typeof budgetSettingsBody>;

export const createLineBody = z.strictObject({
  name: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().max(200).nullish(),
  planned: nonNegative,
});
export type CreateLineBody = z.output<typeof createLineBody>;

export const updateLineBody = z.strictObject({
  expectedVersion: version,
  name: z.string().trim().min(1).max(200).optional(),
  nameAr: z.string().trim().max(200).nullable().optional(),
  planned: nonNegative.optional(),
});
export type UpdateLineBody = z.output<typeof updateLineBody>;

export const logExpenseBody = z.strictObject({
  amount: money.refine((v) => !isMoneyString(v) || !parseMoney(v).isZero(), 'must not be zero'),
  note: z.string().trim().max(500).nullish(),
  incurredOn: z.iso.date().optional(),
});
export type LogExpenseBody = z.output<typeof logExpenseBody>;
