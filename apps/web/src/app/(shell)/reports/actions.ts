'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type { ExportJob, ReportFilters, Schedule, ScheduleInput } from '../../../lib/api/reports';
import { getReportsApi } from '../../../lib/api/reports.server';

/** Server actions behind the exports and schedules panels. The API owns every authorization decision. */

export async function requestExportAction(
  filters: ReportFilters,
): Promise<ActionResult<ExportJob>> {
  return toActionResult(async () => (await getReportsApi()).createExport(filters));
}

export async function createScheduleAction(input: ScheduleInput): Promise<ActionResult<Schedule>> {
  return toActionResult(async () => (await getReportsApi()).createSchedule(input));
}

export async function setScheduleActiveAction(
  id: string,
  active: boolean,
): Promise<ActionResult<Schedule>> {
  return toActionResult(async () => (await getReportsApi()).setScheduleActive(id, active));
}

export async function listExportsAction(): Promise<ActionResult<ExportJob[]>> {
  return toActionResult(async () => (await (await getReportsApi()).listExports()).items);
}

/** A short-lived signed URL. The API re-checks the caller's access now; a revoked member gets a 403 here. */
export async function downloadExportAction(id: string): Promise<ActionResult<{ url: string }>> {
  return toActionResult(async () => {
    const { url } = await (await getReportsApi()).download(id);
    return { url };
  });
}
