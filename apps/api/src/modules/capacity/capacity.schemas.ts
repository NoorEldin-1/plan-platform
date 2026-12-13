import { z } from 'zod';
import { normalizeTimeZone } from '../brands/brands.schemas.js';
import { isCalendarDay } from './capacity.time.js';

const id = z.guid().transform((s) => s.toLowerCase());
const day = z.string().refine(isCalendarDay, 'must be a calendar day (yyyy-mm-dd)');
const name = z.string().trim().min(1).max(120);
const note = z.string().trim().max(500);

const timeZone = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((tz) => normalizeTimeZone(tz) !== null, 'must be an IANA time zone such as Africa/Cairo')
  .transform((tz) => normalizeTimeZone(tz) as string);

export const shiftDay = z
  .strictObject({
    weekday: z.number().int().min(1).max(7),
    startMinute: z.number().int().min(0).max(1439),
    endMinute: z.number().int().min(1).max(2879),
    breakMinutes: z.number().int().min(0).max(1440).default(0),
  })
  .refine((d) => d.endMinute > d.startMinute && d.endMinute - d.startMinute <= 1440, {
    message: 'a shift ends after it starts and lasts at most 24 hours',
  })
  .refine((d) => d.breakMinutes < d.endMinute - d.startMinute, {
    message: 'the break must be shorter than the shift',
  });

const days = z
  .array(shiftDay)
  .max(7)
  .refine((a) => new Set(a.map((d) => d.weekday)).size === a.length, 'one shift per weekday');

export const createScheduleBody = z.strictObject({
  name,
  timeZone,
  days,
  isDefault: z.boolean().default(false),
});
export type CreateScheduleBody = z.output<typeof createScheduleBody>;

export const updateScheduleBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: name.optional(),
  timeZone: timeZone.optional(),
  days: days.optional(),
  isDefault: z.boolean().optional(),
});
export type UpdateScheduleBody = z.output<typeof updateScheduleBody>;

export const createAssignmentBody = z.strictObject({
  membershipId: id,
  scheduleId: id,
  effectiveFrom: day,
});
export type CreateAssignmentBody = z.output<typeof createAssignmentBody>;

export const listAssignmentsQuery = z.strictObject({ membershipId: id.optional() });
export type ListAssignmentsQuery = z.output<typeof listAssignmentsQuery>;

export const createHolidayBody = z.strictObject({
  date: day,
  name,
  scheduleId: id.nullish(),
});
export type CreateHolidayBody = z.output<typeof createHolidayBody>;

const range = z.strictObject({ from: day.optional(), to: day.optional() });
export const listHolidaysQuery = range.refine(
  (q) => !q.from || !q.to || q.from <= q.to,
  'from is after to',
);
export type ListHolidaysQuery = z.output<typeof listHolidaysQuery>;

export const createLeaveBody = z
  .strictObject({
    membershipId: id,
    startDate: day,
    endDate: day,
    kind: z.enum(['annual', 'sick', 'unpaid', 'other']),
    minutesPerDay: z.number().int().min(1).max(1440).nullish(),
    note: note.nullish(),
  })
  .refine((v) => v.startDate <= v.endDate, 'endDate is before startDate');
export type CreateLeaveBody = z.output<typeof createLeaveBody>;

export const requestLeaveBody = z
  .strictObject({
    startDate: day,
    endDate: day,
    kind: z.enum(['annual', 'sick', 'unpaid', 'other']),
    minutesPerDay: z.number().int().min(1).max(1440).nullish(),
    note: note.nullish(),
  })
  .refine((v) => v.startDate <= v.endDate, 'endDate is before startDate');
export type RequestLeaveBody = z.output<typeof requestLeaveBody>;

export const decideLeaveBody = z
  .strictObject({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().trim().max(2000).optional(),
  })
  .refine((v) => v.decision === 'approve' || (v.reason?.length ?? 0) >= 3, {
    message: 'a reason is required to reject',
  });
export type DecideLeaveBody = z.output<typeof decideLeaveBody>;

export const cancelLeaveBody = z.strictObject({ expectedVersion: z.number().int().min(1) });
export type CancelLeaveBody = z.output<typeof cancelLeaveBody>;

export const listLeaveQuery = z.strictObject({
  from: day.optional(),
  to: day.optional(),
  membershipId: id.optional(),
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
  /** Only the caller's own leave (the "my leave" page), whatever else they may see. */
  mine: z.enum(['true']).optional(),
});
export type ListLeaveQuery = z.output<typeof listLeaveQuery>;

const allocationShape = {
  startDate: day,
  endDate: day,
  unit: z.enum(['minutes_per_week', 'percent']),
  amount: z.number().int().min(1).max(10080),
  note: note.nullish(),
};
const allocationChecks = (v: {
  unit?: string | undefined;
  amount?: number | undefined;
  startDate?: string | undefined;
  endDate?: string | undefined;
}): boolean =>
  !(v.unit === 'percent' && v.amount !== undefined && v.amount > 100) &&
  !(v.startDate && v.endDate && v.startDate > v.endDate);

export const createAllocationBody = z
  .strictObject({ membershipId: id, projectId: id, ...allocationShape })
  .refine(allocationChecks, 'percent is 1-100 and endDate is not before startDate');
export type CreateAllocationBody = z.output<typeof createAllocationBody>;

export const updateAllocationBody = z
  .strictObject({
    expectedVersion: z.number().int().min(1),
    startDate: allocationShape.startDate.optional(),
    endDate: allocationShape.endDate.optional(),
    unit: allocationShape.unit.optional(),
    amount: allocationShape.amount.optional(),
    note: allocationShape.note,
  })
  .refine(allocationChecks, 'percent is 1-100 and endDate is not before startDate');
export type UpdateAllocationBody = z.output<typeof updateAllocationBody>;

export const listAllocationsQuery = z.strictObject({
  projectId: id.optional(),
  membershipId: id.optional(),
  from: day.optional(),
  to: day.optional(),
});
export type ListAllocationsQuery = z.output<typeof listAllocationsQuery>;

export const MAX_WORKLOAD_DAYS = 366;
export const MAX_WORKLOAD_MEMBERS = 100;

export const workloadQuery = z
  .strictObject({
    from: day.optional(),
    to: day.optional(),
    membershipId: id.optional(),
    departmentId: id.optional(),
    projectId: id.optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to, 'from is after to');
export type WorkloadQuery = z.output<typeof workloadQuery>;
