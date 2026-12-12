'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type {
  ApprovalRequest,
  ApprovalTemplateDetail,
  CreateDelegationInput,
  DecideInput,
  Delegation,
  SubmitInput,
  TemplateDefinition,
} from '../../../lib/api/approvals';
import { getApprovalsApi } from '../../../lib/api/approvals.server';

/** Server actions behind the approval screens: run with the session's token; the API re-checks every rule. */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getApprovalsApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getApprovalsApi()));

export async function decideAction(
  id: string,
  input: DecideInput,
): Promise<ActionResult<ApprovalRequest>> {
  return run((api) => api.decide(id, input));
}

export async function cancelRequestAction(
  id: string,
  reason?: string,
): Promise<ActionResult<ApprovalRequest>> {
  return run((api) => api.cancelRequest(id, reason ? { reason } : {}));
}

export async function submitRequestAction(
  input: SubmitInput,
): Promise<ActionResult<ApprovalRequest>> {
  return run((api) => api.submitRequest(input));
}

export async function createTemplateAction(input: {
  key: string;
  name: string;
  resourceType: string;
  definition: TemplateDefinition;
}): Promise<ActionResult<ApprovalTemplateDetail>> {
  return run((api) => api.createTemplate(input));
}

export async function publishTemplateVersionAction(
  id: string,
  input: { definition: TemplateDefinition; expectedLatestVersion?: number },
): Promise<ActionResult<ApprovalTemplateDetail>> {
  return run((api) => api.createTemplateVersion(id, input));
}

export async function archiveTemplateAction(
  id: string,
): Promise<ActionResult<ApprovalTemplateDetail>> {
  return run((api) => api.archiveTemplate(id));
}

export async function createDelegationAction(
  input: CreateDelegationInput,
): Promise<ActionResult<Delegation>> {
  return run((api) => api.createDelegation(input));
}

export async function revokeDelegationAction(id: string): Promise<ActionResult<Delegation>> {
  return run((api) => api.revokeDelegation(id));
}
