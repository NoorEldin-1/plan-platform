/**
 * Every API path the acceptance scenarios use, in one place. Organization/access routes follow what task 1.9
 * implemented; invitation routes follow spec p.15 (`POST /organizations/:id/invitations`) and
 * `apps/api/src/modules/invitations` (task 1.10). If a route moves, change it here and nowhere else.
 */
const V1 = '/api/v1';

export const routes = {
  me: `${V1}/me`,
  myOrganizations: `${V1}/me/organizations`,

  organization: (id: string) => `${V1}/organizations/${id}`,
  transferOwnership: (id: string) => `${V1}/organizations/${id}/transfer-ownership`,

  departments: `${V1}/departments`,
  department: (id: string) => `${V1}/departments/${id}`,
  teams: `${V1}/teams`,
  team: (id: string) => `${V1}/teams/${id}`,

  members: `${V1}/members`,
  member: (id: string) => `${V1}/members/${id}`,
  suspend: (id: string) => `${V1}/members/${id}/suspend`,
  reactivate: (id: string) => `${V1}/members/${id}/reactivate`,
  grants: (membershipId: string) => `${V1}/memberships/${membershipId}/grants`,
  grant: (membershipId: string, grantId: string) =>
    `${V1}/memberships/${membershipId}/grants/${grantId}`,

  permissions: `${V1}/permissions`,
  roles: `${V1}/roles`,
  role: (id: string) => `${V1}/roles/${id}`,

  // Invitations (task 1.10; spec p.15 `POST /organizations/:id/invitations`)
  invitations: (orgId: string) => `${V1}/organizations/${orgId}/invitations`,
  invitationRevoke: (orgId: string, id: string) =>
    `${V1}/organizations/${orgId}/invitations/${id}/revoke`,
  invitationResend: (orgId: string, id: string) =>
    `${V1}/organizations/${orgId}/invitations/${id}/resend`,
  invitePreview: (token: string) => `${V1}/invites/${encodeURIComponent(token)}`,
  inviteAccept: (token: string) => `${V1}/invites/${encodeURIComponent(token)}/accept`,

  // Audit (spec p.15: GET /audit-logs)
  auditLogs: `${V1}/audit-logs`,
} as const;
