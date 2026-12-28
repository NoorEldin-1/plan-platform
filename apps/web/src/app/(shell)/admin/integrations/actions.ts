'use server';

import type { OneOsStatus } from '../../../../lib/api/content-plan';
import { getContentPlanApi } from '../../../../lib/api/content-plan.server';
import { toActionResult, type ActionResult } from '../../../../lib/api/org';

/** The One OS connection of the organization (the API checks `integration.manage` again). */
export async function connectOneOsAction(apiKey: string): Promise<ActionResult<OneOsStatus>> {
  return toActionResult(async () => (await getContentPlanApi()).connectOneOs(apiKey));
}
export async function disconnectOneOsAction(): Promise<ActionResult<OneOsStatus>> {
  return toActionResult(async () => (await getContentPlanApi()).disconnectOneOs());
}
