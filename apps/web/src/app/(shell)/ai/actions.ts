'use server';

import type { AiAnswer, AiAskInput, AiProposal, PickOption } from '../../../lib/api/ai';
import { getAiApi } from '../../../lib/api/ai.server';
import { toActionResult, type ActionResult } from '../../../lib/api/org';

/** Server actions behind the AI workspace: they run with the session's token; the API re-checks everything. */
export async function askAction(input: AiAskInput): Promise<ActionResult<AiAnswer>> {
  return toActionResult(async () => (await getAiApi()).ask(input));
}

/** Applies the exact proposal the user reviewed (its payload and hash travel back unchanged). */
export async function applyProposalAction(
  proposal: Pick<AiProposal, 'id' | 'payload' | 'payloadHash'>,
): Promise<ActionResult<AiProposal>> {
  return toActionResult(async () => (await getAiApi()).apply(proposal));
}

export async function rejectProposalAction(id: string): Promise<ActionResult<AiProposal>> {
  return toActionResult(async () => (await getAiApi()).reject(id));
}

export async function listTasksAction(projectId: string): Promise<ActionResult<PickOption[]>> {
  return toActionResult(async () => (await getAiApi()).tasks(projectId));
}
