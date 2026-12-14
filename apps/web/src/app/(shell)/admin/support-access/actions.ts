'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type { SupportGrant } from '../../../../lib/api/support-access';
import { getSupportAccessApi } from '../../../../lib/api/support-access.server';

/** Owner decisions on support access. They run with the session's token; the API authorizes and audits them. */
export async function approveSupportAccessAction(
  id: string,
  hours: number,
): Promise<ActionResult<SupportGrant>> {
  return toActionResult(async () => (await getSupportAccessApi()).approve(id, { hours }));
}

export async function denySupportAccessAction(id: string): Promise<ActionResult<SupportGrant>> {
  return toActionResult(async () => (await getSupportAccessApi()).deny(id));
}

export async function revokeSupportAccessAction(id: string): Promise<ActionResult<SupportGrant>> {
  return toActionResult(async () => (await getSupportAccessApi()).revoke(id));
}
