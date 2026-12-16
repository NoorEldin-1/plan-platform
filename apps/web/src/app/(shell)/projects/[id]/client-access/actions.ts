'use server';

import { toActionResult, type ActionResult } from '../../../../../lib/api/org';
import type { ClientGrant, ClientShare, ShareableType } from '../../../../../lib/api/portal';
import { getPortalApi } from '../../../../../lib/api/portal.server';

/** Server actions of the staff side of the client portal (the API checks `client.manage_access`). */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getPortalApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getPortalApi()));

export async function grantAccessAction(
  projectId: string,
  membershipId: string,
): Promise<ActionResult<ClientGrant>> {
  return run((api) => api.grantAccess(projectId, { membershipId }));
}
export async function inviteClientAction(
  projectId: string,
  email: string,
  locale: 'en' | 'ar',
): Promise<ActionResult<{ email: string; inviteLink: string; expiresAt: string }>> {
  return run((api) => api.inviteClient(projectId, { email, locale }));
}
export async function revokeAccessAction(
  projectId: string,
  grantId: string,
): Promise<ActionResult<void>> {
  return run((api) => api.revokeAccess(projectId, grantId));
}
export async function shareAction(
  projectId: string,
  resourceType: ShareableType,
  resourceId: string,
  revision?: number,
  membershipIds?: string[],
): Promise<ActionResult<ClientShare>> {
  return run((api) =>
    api.share(projectId, {
      resourceType,
      resourceId,
      ...(revision !== undefined ? { revision } : {}),
      ...(membershipIds && membershipIds.length > 0
        ? { audience: 'named' as const, membershipIds }
        : {}),
    }),
  );
}
export async function unshareAction(
  projectId: string,
  shareId: string,
): Promise<ActionResult<void>> {
  return run((api) => api.unshare(projectId, shareId));
}
export async function requestApprovalAction(
  projectId: string,
  deliverableId: string,
): Promise<ActionResult<{ requestId: string; status: string; revision: number }>> {
  return run((api) => api.requestApproval(projectId, deliverableId));
}
