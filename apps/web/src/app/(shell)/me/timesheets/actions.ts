'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type { TimesheetPeriodKind, TimesheetView } from '../../../../lib/api/timesheets';
import { getTimesheetsApi } from '../../../../lib/api/timesheets.server';

/** Server actions behind /me/timesheets. The API re-checks every permission, lock and state. */

export async function submitTimesheetAction(
  periodStart: string,
): Promise<ActionResult<TimesheetView>> {
  return toActionResult(async () => (await getTimesheetsApi()).submit(periodStart));
}

export async function withdrawTimesheetAction(id: string): Promise<ActionResult<TimesheetView>> {
  return toActionResult(async () => (await getTimesheetsApi()).withdraw(id));
}

export async function reopenTimesheetAction(
  id: string,
  reason: string,
  expectedVersion: number,
): Promise<ActionResult<TimesheetView>> {
  return toActionResult(async () => (await getTimesheetsApi()).reopen(id, reason, expectedVersion));
}

export async function setTimesheetPeriodAction(
  period: TimesheetPeriodKind,
): Promise<ActionResult<{ period: TimesheetPeriodKind }>> {
  return toActionResult(async () => (await getTimesheetsApi()).setSettings(period));
}
