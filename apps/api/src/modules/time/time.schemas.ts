import { z } from 'zod';

/** One entry never exceeds a day; a longer interval is split by the member (or corrected after the fact). */
export const MAX_ENTRY_MINUTES = 1440;
/** Clock skew tolerated for "not in the future". */
export const FUTURE_TOLERANCE_MS = 2 * 60_000;

export const isIanaZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return zone.includes('/') || zone === 'UTC';
  } catch {
    return false;
  }
};

const zone = z.string().trim().min(1).max(64).refine(isIanaZone, 'must be an IANA time zone');
const instant = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const note = z.string().trim().max(1000);
const reason = z.string().trim().min(3).max(500);
const id = z.guid().transform((s) => s.toLowerCase());
const date = z.iso.date();
const duration = z.number().int().min(1).max(MAX_ENTRY_MINUTES);

/** A timer is logged against a task (its project is derived) or directly against a project. */
const target = {
  taskId: id.optional(),
  projectId: id.optional(),
};

export const startTimerBody = z
  .strictObject({ ...target, note: note.optional(), timeZone: zone.optional() })
  .refine((v) => Boolean(v.taskId) || Boolean(v.projectId), 'taskId or projectId is required');
export type StartTimerBody = z.output<typeof startTimerBody>;

export const stopTimerBody = z.strictObject({ entryId: id.optional(), note: note.optional() });
export type StopTimerBody = z.output<typeof stopTimerBody>;

/** Either a dated duration (`workDate` + `durationMinutes`) or an interval (`startedAt` + `endedAt`). */
export const manualEntryBody = z
  .strictObject({
    ...target,
    note: note.optional(),
    timeZone: zone.optional(),
    workDate: date.optional(),
    durationMinutes: duration.optional(),
    startedAt: instant.optional(),
    endedAt: instant.optional(),
  })
  .refine((v) => Boolean(v.taskId) || Boolean(v.projectId), 'taskId or projectId is required')
  .refine((v) => {
    const interval = v.startedAt !== undefined && v.endedAt !== undefined;
    const dated = v.workDate !== undefined && v.durationMinutes !== undefined;
    if (interval) return !dated && v.workDate === undefined && v.durationMinutes === undefined;
    return dated && v.startedAt === undefined && v.endedAt === undefined;
  }, 'give workDate + durationMinutes, or startedAt + endedAt');
export type ManualEntryBody = z.output<typeof manualEntryBody>;

/** A correction: the reason is mandatory, the original capture is never overwritten. */
export const correctEntryBody = z
  .strictObject({
    expectedVersion: z.number().int().min(1),
    reason,
    ...target,
    note: note.optional(),
    startedAt: instant.optional(),
    endedAt: instant.optional(),
    durationMinutes: duration.optional(),
    workDate: date.optional(),
  })
  .refine((v) => (v.startedAt === undefined) === (v.endedAt === undefined), {
    message: 'startedAt and endedAt are corrected together',
  })
  .refine(
    (v) =>
      v.taskId !== undefined ||
      v.projectId !== undefined ||
      v.note !== undefined ||
      v.startedAt !== undefined ||
      v.durationMinutes !== undefined ||
      v.workDate !== undefined,
    'at least one field must change',
  );
export type CorrectEntryBody = z.output<typeof correctEntryBody>;

export const voidEntryBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  reason,
});
export type VoidEntryBody = z.output<typeof voidEntryBody>;

export const listEntriesQuery = z.strictObject({
  from: date.optional(),
  to: date.optional(),
  projectId: id.optional(),
  taskId: id.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type ListEntriesQuery = z.output<typeof listEntriesQuery>;
