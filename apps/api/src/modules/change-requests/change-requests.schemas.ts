import { z } from 'zod';
import { isMoneyString } from '../budgets/budgets.math.js';

const money = z
  .string({ error: 'send amounts as decimal strings, e.g. "1250.50"' })
  .trim()
  .refine(isMoneyString, 'must be an exact amount with at most 2 decimals');
const deliverables = z.array(z.string().trim().min(1).max(200)).max(50);
const version = z.number().int().min(1);

export const createChangeRequestBody = z.strictObject({
  title: z.string().trim().min(1).max(300),
  description: z.string().trim().max(4000).nullish(),
  timeImpactDays: z.number().int().min(-3650).max(3650).default(0),
  costImpact: money.default('0.00'),
  deliverables: deliverables.default([]),
  /** Create and submit for approval in one step. */
  submit: z.boolean().default(false),
  templateKey: z.string().trim().min(1).max(64).optional(),
});
export type CreateChangeRequestBody = z.output<typeof createChangeRequestBody>;

export const updateChangeRequestBody = z.strictObject({
  expectedVersion: version,
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  timeImpactDays: z.number().int().min(-3650).max(3650).optional(),
  costImpact: money.optional(),
  deliverables: deliverables.optional(),
});
export type UpdateChangeRequestBody = z.output<typeof updateChangeRequestBody>;

export const submitChangeRequestBody = z.strictObject({
  expectedVersion: version,
  templateKey: z.string().trim().min(1).max(64).optional(),
});
export type SubmitChangeRequestBody = z.output<typeof submitChangeRequestBody>;

export const withdrawChangeRequestBody = z.strictObject({
  expectedVersion: version,
  reason: z.string().trim().max(1000).nullish(),
});
export type WithdrawChangeRequestBody = z.output<typeof withdrawChangeRequestBody>;
