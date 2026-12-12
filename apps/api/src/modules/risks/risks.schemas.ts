import { z } from 'zod';

const id = z.guid().transform((s) => s.toLowerCase());
const level = z.number().int().min(1).max(5);
// z.iso.date() rejects impossible days (e.g. 2026-02-30) without throwing
const date = z.iso.date();
const status = z.enum(['open', 'mitigated', 'accepted', 'closed']);

export const createRiskBody = z.strictObject({
  title: z.string().trim().min(1).max(300),
  description: z.string().trim().max(4000).nullish(),
  probability: level,
  impact: level,
  ownerMembershipId: id,
  response: z.string().trim().max(4000).nullish(),
  dueDate: date.nullish(),
  status: status.optional(),
  isBlocking: z.boolean().optional(),
});
export type CreateRiskBody = z.output<typeof createRiskBody>;

export const updateRiskBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  probability: level.optional(),
  impact: level.optional(),
  ownerMembershipId: id.optional(),
  response: z.string().trim().max(4000).nullable().optional(),
  dueDate: date.nullable().optional(),
  status: status.optional(),
  isBlocking: z.boolean().optional(),
});
export type UpdateRiskBody = z.output<typeof updateRiskBody>;

export const riskListQuery = z.strictObject({
  status: z.enum(['open', 'mitigated', 'accepted', 'closed', 'all']).default('all'),
  probability: z.coerce.number().int().min(1).max(5).optional(),
  impact: z.coerce.number().int().min(1).max(5).optional(),
});
export type RiskListQuery = z.output<typeof riskListQuery>;
