'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type { MyDailyReport, SaveDailyReportInput } from '../../../../lib/api/daily-reports';
import { getDailyReportsApi } from '../../../../lib/api/daily-reports.server';

/** Server actions behind the daily report screens: they run with the session's token; the API re-checks everything. */
export async function saveDailyReportAction(
  input: SaveDailyReportInput,
): Promise<ActionResult<MyDailyReport>> {
  return toActionResult(async () => (await getDailyReportsApi()).save(input));
}
