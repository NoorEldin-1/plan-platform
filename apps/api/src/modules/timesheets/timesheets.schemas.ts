import { z } from 'zod';
import { PERIOD_KINDS } from './timesheets.period.js';

const id = z.guid().transform((s) => s.toLowerCase());
const date = z.iso.date();
const reason = z.string().trim().min(3).max(500);

/** Any calendar date inside the period; the service resolves the period (weekly or monthly) around it. */
export const periodDateParam = z.iso.date();

export const settingsBody = z.strictObject({ period: z.enum(PERIOD_KINDS) });
export type SettingsBody = z.output<typeof settingsBody>;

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
