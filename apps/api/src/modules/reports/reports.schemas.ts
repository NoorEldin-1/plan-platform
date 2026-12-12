import { GRANULARITIES, WINDOWS } from '@plan/reports';
import { z } from 'zod';

const id = z.guid().transform((s) => s.toLowerCase());
const day = z.iso.date();
const currency = z
  .string()
  .regex(/^[A-Za-z]{3}$/)
  .transform((s) => s.toUpperCase());

/** Filters + the period of one report. Everything is optional: the default is the last 30 days in the tenant zone. */
const params = {
  from: day.optional(),
  to: day.optional(),
  granularity: z.enum(GRANULARITIES).optional(),
  workspaceId: id.optional(),
  departmentId: id.optional(),
  projectId: id.optional(),
  currency: currency.optional(),
  brandId: id.optional(),
};

export const runReportQuery = z.strictObject({ type: z.string().trim().min(1).max(64), ...params });
export type RunReportQuery = z.output<typeof runReportQuery>;

export const createExportBody = z.strictObject({
  type: z.string().trim().min(1).max(64),
  format: z.enum(['csv']).default('csv'),
  ...params,
});
export type CreateExportBody = z.output<typeof createExportBody>;

/** A scheduled report has a RELATIVE window; the concrete days are resolved at every run. */
const scheduleParams = {
  window: z.enum(WINDOWS),
  granularity: z.enum(GRANULARITIES).optional(),
  workspaceId: id.optional(),
  departmentId: id.optional(),
  projectId: id.optional(),
  currency: currency.optional(),
  brandId: id.optional(),
};

const timing = {
  cadence: z.enum(['daily', 'weekly', 'monthly']),
  hour: z.number().int().min(0).max(23),
  weekday: z.number().int().min(1).max(7).optional(),
  dayOfMonth: z.number().int().min(1).max(28).optional(),
};

const recipients = z.array(id).min(1).max(25);

function timingShape(v: {
  cadence: string;
  weekday?: number | undefined;
  dayOfMonth?: number | undefined;
}): boolean {
  if (v.cadence === 'daily') return v.weekday === undefined && v.dayOfMonth === undefined;
  if (v.cadence === 'weekly') return v.weekday !== undefined && v.dayOfMonth === undefined;
  return v.dayOfMonth !== undefined && v.weekday === undefined;
}
const TIMING_MESSAGE =
  'daily takes no day, weekly needs weekday (1-7), monthly needs dayOfMonth (1-28)';

export const createScheduleBody = z
  .strictObject({
    name: z.string().trim().min(1).max(120),
    type: z.string().trim().min(1).max(64),
    ...scheduleParams,
    ...timing,
    recipientMembershipIds: recipients,
  })
  .refine(timingShape, TIMING_MESSAGE);
export type CreateScheduleBody = z.output<typeof createScheduleBody>;

export const updateScheduleBody = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    active: z.boolean().optional(),
    recipientMembershipIds: recipients.optional(),
    cadence: timing.cadence.optional(),
    hour: timing.hour.optional(),
    weekday: timing.weekday,
    dayOfMonth: timing.dayOfMonth,
  })
  .refine((v) => Object.keys(v).length > 0, 'nothing to change');
export type UpdateScheduleBody = z.output<typeof updateScheduleBody>;
