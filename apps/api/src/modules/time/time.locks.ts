import type { Tx } from '@plan/database';
import { conflict } from '../organizations/errors.js';

/** Stable code of the "this week is submitted or approved" refusal (task 3.9). */
export const PERIOD_LOCKED = 'TIMESHEET_PERIOD_LOCKED';

/** The database trigger that locks a submitted or approved period refused the write. */
export function isPeriodLockedViolation(e: unknown): boolean {
  const text = String((e as { message?: unknown } | null)?.message ?? '');
  const cause = JSON.stringify((e as { meta?: unknown } | null)?.meta ?? '');
  return /timesheet_period_locked/.test(text) || /timesheet_period_locked/.test(cause);
}

export const periodLocked = (details?: unknown) =>
  conflict(
    PERIOD_LOCKED,
    'The timesheet period is submitted or approved; its time cannot change',
    details,
  );

/**
 * Friendly pre-check (the trigger is the authority): none of the member's `dates` may fall in a submitted or
 * approved timesheet period.
 */
export async function assertPeriodsOpen(
  tx: Tx,
  organizationId: string,
  membershipId: string,
  dates: readonly string[],
): Promise<void> {
  const unique = [...new Set(dates)];
  if (unique.length === 0) return;
  const hit = await tx.$queryRaw<
    { id: string; status: string; period_start: Date; period_end: Date }[]
  >`
    SELECT id, status, period_start, period_end FROM timesheets
    WHERE organization_id = ${organizationId}::uuid AND membership_id = ${membershipId}::uuid
      AND status IN ('submitted', 'approved')
      AND EXISTS (SELECT 1 FROM unnest(${unique}::date[]) d WHERE d BETWEEN period_start AND period_end)
    LIMIT 1`;
  const t = hit[0];
  if (t) {
    throw periodLocked({
      timesheetId: t.id,
      status: t.status,
      periodStart: t.period_start.toISOString().slice(0, 10),
      periodEnd: t.period_end.toISOString().slice(0, 10),
    });
  }
}
