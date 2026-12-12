import { z } from 'zod';

const id = z.guid().transform((s) => s.toLowerCase());
const date = z.iso.date();
const reason = z.string().trim().min(3).max(500);

/** Periods are ISO weeks: Monday to Sunday. */
export const isMonday = (d: string): boolean => new Date(`${d}T00:00:00Z`).getUTCDay() === 1;

export const periodStartParam = z.iso.date().refine(isMonday, 'a period starts on a Monday');

export const TIMESHEET_STATUSES = [
  'open',
  'submitted',
  'changes_requested',
  'rejected',
  'approved',
  'reopened',
] as const;
export type TimesheetStatus = (typeof TIMESHEET_STATUSES)[number];

/** Statuses in which the member may still edit the week's time. */
export const EDITABLE_STATUSES: readonly TimesheetStatus[] = [
  'open',
  'changes_requested',
  'rejected',
  'reopened',
];

export const submitBody = z.strictObject({
  /** Which approval template to use when the organization has more than one for timesheets. */
  templateKey: z.string().trim().min(1).max(80).optional(),
});
export type SubmitBody = z.output<typeof submitBody>;

export const withdrawBody = z.strictObject({ reason: reason.optional() });
export type WithdrawBody = z.output<typeof withdrawBody>;

/** A correction of an approved period: the reason is mandatory and kept in the history. */
export const reopenBody = z.strictObject({
  expectedVersion: z.number().int().min(1).optional(),
  reason,
});
export type ReopenBody = z.output<typeof reopenBody>;

export const listMineQuery = z.strictObject({
  from: date.optional(),
  to: date.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(26),
});
export type ListMineQuery = z.output<typeof listMineQuery>;

export const reviewQuery = z.strictObject({
  status: z.enum(TIMESHEET_STATUSES).optional(),
  membershipId: id.optional(),
  from: date.optional(),
  to: date.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ReviewQuery = z.output<typeof reviewQuery>;

export const exportQuery = z.strictObject({
  from: date,
  to: date,
  membershipId: id.optional(),
});
export type ExportQuery = z.output<typeof exportQuery>;
