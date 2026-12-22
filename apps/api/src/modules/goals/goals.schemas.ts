import { z } from 'zod';

const id = z.guid().transform((s) => s.toLowerCase());
const date = z.iso.date();
/** The projects that deliver the goal; on update the list replaces the one before. */
const projectIds = z.array(id).max(20);
const money = z.number().finite().min(-1e12).max(1e12);

export const OBJECTIVE_STATUSES = ['draft', 'active', 'closed'] as const;
export const CONFIDENCES = ['on_track', 'at_risk', 'off_track'] as const;
export const KR_UNITS = ['number', 'percent', 'currency'] as const;

export const createObjectiveBody = z
  .strictObject({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(4000).nullish(),
    ownerMembershipId: id.optional(),
    departmentId: id.nullish(),
    parentObjectiveId: id.nullish(),
    periodStart: date,
    periodEnd: date,
    projectIds: projectIds.optional(),
  })
  .refine((b) => b.periodEnd >= b.periodStart, {
    path: ['periodEnd'],
    message: 'The period must not end before it starts',
  });
export type CreateObjectiveBody = z.output<typeof createObjectiveBody>;

export const updateObjectiveBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  ownerMembershipId: id.optional(),
  parentObjectiveId: id.nullable().optional(),
  periodStart: date.optional(),
  periodEnd: date.optional(),
  status: z.enum(OBJECTIVE_STATUSES).optional(),
  projectIds: projectIds.optional(),
});
export type UpdateObjectiveBody = z.output<typeof updateObjectiveBody>;

export const objectiveListQuery = z.strictObject({
  status: z.enum([...OBJECTIVE_STATUSES, 'all']).default('all'),
  departmentId: id.optional(),
  q: z.string().trim().min(1).max(120).optional(),
});
export type ObjectiveListQuery = z.output<typeof objectiveListQuery>;

export const createKeyResultBody = z.strictObject({
  title: z.string().trim().min(1).max(200),
  unit: z.enum(KR_UNITS).default('number'),
  startValue: money.default(0),
  targetValue: money,
  ownerMembershipId: id.optional(),
});
export type CreateKeyResultBody = z.output<typeof createKeyResultBody>;

export const updateKeyResultBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  targetValue: money.optional(),
  ownerMembershipId: id.optional(),
});
export type UpdateKeyResultBody = z.output<typeof updateKeyResultBody>;

export const checkInBody = z.strictObject({
  value: money,
  confidence: z.enum(CONFIDENCES).default('on_track'),
  note: z.string().trim().max(2000).nullish(),
});
export type CheckInBody = z.output<typeof checkInBody>;
