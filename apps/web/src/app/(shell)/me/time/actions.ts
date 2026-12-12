'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type {
  ManualEntryInput,
  TimeEntry,
  TimeRevision,
  TimeTarget,
} from '../../../../lib/api/time';
import { getTimeApi } from '../../../../lib/api/time.server';

/** Server actions behind the timer and /me/time. The API re-checks permissions, the single-timer rule and overlaps. */

export async function startTimerAction(
  target: TimeTarget,
  note?: string,
): Promise<ActionResult<TimeEntry>> {
  return toActionResult(async () =>
    (await getTimeApi()).start({ ...target, ...(note ? { note } : {}) }),
  );
}

export async function stopTimerAction(entryId?: string): Promise<ActionResult<TimeEntry>> {
  return toActionResult(async () => (await (await getTimeApi()).stop(entryId)).entry);
}

export async function createManualEntryAction(
  input: ManualEntryInput,
): Promise<ActionResult<TimeEntry>> {
  return toActionResult(async () => (await getTimeApi()).createManual(input));
}

export async function correctEntryAction(
  id: string,
  expectedVersion: number,
  reason: string,
  change: { durationMinutes?: number; note?: string },
): Promise<ActionResult<TimeEntry>> {
  return toActionResult(async () =>
    (await getTimeApi()).correct(id, expectedVersion, reason, change),
  );
}

export async function voidEntryAction(
  id: string,
  expectedVersion: number,
  reason: string,
): Promise<ActionResult<TimeEntry>> {
  return toActionResult(async () => (await getTimeApi()).voidEntry(id, expectedVersion, reason));
}

export async function getEntryHistoryAction(
  id: string,
): Promise<ActionResult<{ entry: TimeEntry; revisions: TimeRevision[] }>> {
  return toActionResult(async () => (await getTimeApi()).get(id));
}
