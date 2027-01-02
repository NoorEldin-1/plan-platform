'use server';

import {
  toActionResult,
  type ActionResult,
  type GrantInput,
  type Grant,
  type Member,
  type MemberAiAccess,
  type Department,
  type Team,
  type Role,
  type Organization,
} from '../../../lib/api/org';
import { getOrgApi } from '../../../lib/api/org.server';
import { getProjectsApi } from '../../../lib/api/projects.server';

/**
 * Server actions behind the organization screens. They run on the server with the session's access token (the
 * browser never sees it), Next verifies the request origin (CSRF), and the API re-checks every permission.
 * Failures come back as `{ ok: false, error }` so the UI can show a precise message.
 */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getOrgApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getOrgApi()));

export async function updateOrganizationAction(
  id: string,
  input: {
    name?: string;
    defaultLocale?: 'en' | 'ar';
    timeZone?: string;
    expectedUpdatedAt: string;
  },
): Promise<ActionResult<Organization>> {
  return run((api) => api.updateOrganization(id, input));
}
export async function transferOwnershipAction(
  id: string,
  input: { successorMembershipId: string; confirm: string; demoteToRoleId?: string },
): Promise<ActionResult<{ ownerMembershipId: string }>> {
  return run((api) => api.transferOwnership(id, input));
}

export async function createDepartmentAction(input: {
  name: string;
  parentId?: string | null;
  managerMembershipId?: string | null;
}): Promise<ActionResult<Department>> {
  return run((api) => api.createDepartment(input));
}
export async function updateDepartmentAction(
  id: string,
  input: {
    name?: string;
    parentId?: string | null;
    managerMembershipId?: string | null;
    expectedUpdatedAt: string;
  },
): Promise<ActionResult<Department>> {
  return run((api) => api.updateDepartment(id, input));
}
export async function deleteDepartmentAction(id: string): Promise<ActionResult<void>> {
  return run((api) => api.deleteDepartment(id));
}

export async function createTeamAction(input: {
  name: string;
  departmentId?: string | null;
}): Promise<ActionResult<Team>> {
  return run((api) => api.createTeam(input));
}
export async function updateTeamAction(
  id: string,
  input: { name?: string; departmentId?: string | null; expectedUpdatedAt: string },
): Promise<ActionResult<Team>> {
  return run((api) => api.updateTeam(id, input));
}
export async function deleteTeamAction(id: string): Promise<ActionResult<void>> {
  return run((api) => api.deleteTeam(id));
}

export async function updateMemberDepartmentAction(
  id: string,
  departmentId: string | null,
  expectedUpdatedAt: string,
): Promise<ActionResult<Member>> {
  return run((api) => api.updateMember(id, { departmentId, expectedUpdatedAt }));
}
export async function suspendMemberAction(
  id: string,
  reason?: string,
): Promise<ActionResult<Member>> {
  return run((api) => api.suspendMember(id, reason));
}
export async function reactivateMemberAction(id: string): Promise<ActionResult<Member>> {
  return run((api) => api.reactivateMember(id));
}
export async function removeMemberAction(id: string, reason?: string): Promise<ActionResult<void>> {
  return run((api) => api.removeMember(id, reason));
}
export async function listMemberAiAccessAction(
  id: string,
): Promise<ActionResult<MemberAiAccess[]>> {
  return run((api) => api.listMemberAiAccess(id));
}
/** Cuts one AI app or token of a member, or all of them. */
export async function revokeMemberAiAccessAction(
  id: string,
  accessId?: string,
): Promise<ActionResult<{ revoked: number }>> {
  return run((api) => api.revokeMemberAiAccess(id, accessId));
}
/** Projects a role can be granted on (Manage roles → Project scope): open projects the caller can see. */
export async function listProjectTargetsAction(): Promise<
  ActionResult<{ id: string; name: string }[]>
> {
  return toActionResult(async () => {
    const page = await (await getProjectsApi()).listProjects({ limit: 100 });
    return page.items.map((p) => ({ id: p.id, name: `${p.code} · ${p.title}` }));
  });
}
export async function listGrantsAction(membershipId: string): Promise<ActionResult<Grant[]>> {
  return run((api) => api.listGrants(membershipId));
}
export async function createGrantAction(
  membershipId: string,
  input: GrantInput,
): Promise<ActionResult<Grant>> {
  return run((api) => api.createGrant(membershipId, input));
}
export async function revokeGrantAction(
  membershipId: string,
  grantId: string,
): Promise<ActionResult<void>> {
  return run((api) => api.revokeGrant(membershipId, grantId));
}

export async function createRoleAction(input: {
  name: string;
  permissions: string[];
}): Promise<ActionResult<Role>> {
  return run((api) => api.createRole(input));
}
export async function updateRoleAction(
  id: string,
  input: { name?: string; permissions?: string[]; expectedUpdatedAt: string },
): Promise<ActionResult<Role>> {
  return run((api) => api.updateRole(id, input));
}
export async function deleteRoleAction(id: string): Promise<ActionResult<void>> {
  return run((api) => api.deleteRole(id));
}
