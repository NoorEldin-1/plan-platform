'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type { ClientDecision, PortalDownload } from '../../../lib/api/portal';
import { getPortalApi } from '../../../lib/api/portal.server';

/** Server actions behind the client portal (the API re-checks the access grant and the share on every call). */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getPortalApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getPortalApi()));

export async function decideAction(
  requestId: string,
  input: { decision: ClientDecision; reason?: string; resourceRevision: number },
): Promise<ActionResult<{ requestId: string; status: string }>> {
  return run((api) => api.decide(requestId, input));
}

export async function downloadAction(
  projectId: string,
  deliverableId: string,
): Promise<ActionResult<PortalDownload>> {
  return run((api) => api.download(projectId, deliverableId));
}

export async function decideContentAction(
  requestId: string,
  input: { decision: 'approve' | 'request_changes'; reason?: string; resourceRevision: number },
): Promise<ActionResult<{ requestId: string; status: string }>> {
  return run((api) => api.decideContent(requestId, input));
}

export async function downloadContentFileAction(
  requestId: string,
  fileId: string,
): Promise<ActionResult<PortalDownload>> {
  return run((api) => api.downloadContentFile(requestId, fileId));
}
