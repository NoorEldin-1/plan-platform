'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type { Competitor, CompetitorInput } from '../../../../lib/api/studio-competitors';
import { getStudioCompetitorsApi } from '../../../../lib/api/studio-competitors.server';

/** Starts following a public account (the API re-checks the permission, the brand scope and the provider). */
export async function followCompetitorAction(
  input: CompetitorInput,
): Promise<ActionResult<Competitor>> {
  return toActionResult(async () => (await getStudioCompetitorsApi()).create(input));
}

/** Stops following: the readings stay, nothing is read any more. */
export async function archiveCompetitorAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<Competitor>> {
  return toActionResult(async () => (await getStudioCompetitorsApi()).archive(id, expectedVersion));
}
