'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type { LegalHold, PlaceHoldInput } from '../../../../lib/api/legal-holds';
import { getLegalHoldsApi } from '../../../../lib/api/legal-holds.server';

/** Places a hold. It runs with the session's token; the API authorizes and audits it. */
export async function placeLegalHoldAction(
  input: PlaceHoldInput,
): Promise<ActionResult<LegalHold>> {
  return toActionResult(async () => (await getLegalHoldsApi()).place(input));
}

export async function releaseLegalHoldAction(
  id: string,
  expectedVersion: number,
  reason: string,
): Promise<ActionResult<LegalHold>> {
  return toActionResult(async () =>
    (await getLegalHoldsApi()).release(id, expectedVersion, reason),
  );
}
