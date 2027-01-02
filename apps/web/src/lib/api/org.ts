/**
 * API client for the organization & access endpoints (task 1.9), until a generated client replaces it.
 *
 * Pure module (no `server-only`, no Next imports): `createHttpOrgApi` talks to the REST API through an injected
 * transport, so it is unit-testable; `org-mock.ts` implements the same {@link OrgApi} for dev tools.
 * Server-side wiring (session token, organization header) lives in `org.server.ts`.
 */

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PageQuery {
  limit?: number;
  cursor?: string;
  q?: string;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  defaultLocale: string;
  timeZone: string;
  status: string;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Department {
  id: string;
  name: string;
  parentId: string | null;
  managerMembershipId: string | null;
  memberCount: number;
  teamCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Team {
  id: string;
  name: string;
  departmentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MemberRole {
  grantId: string;
  roleId: string;
  key: string;
  name: string;
  scopeType: 'organization' | 'workspace' | 'department' | 'project';
  scopeId: string | null;
}

export interface Member {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  status: 'active' | 'suspended';
  departmentId: string | null;
  departmentName: string | null;
  roles: MemberRole[];
  createdAt: string;
  updatedAt: string;
}

/** An AI app connected over OAuth, or a personal token, acting in a member's name. */
export interface MemberAiAccess {
  kind: 'connection' | 'token';
  id: string;
  name: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

export interface Grant {
  id: string;
  roleId: string;
  roleKey: string;
  roleName: string;
  scopeType: 'organization' | 'workspace' | 'department' | 'project';
  scopeId: string | null;
  grantedByMembershipId: string | null;
  createdAt: string;
}

export interface Role {
  id: string;
  key: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
  memberCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PermissionInfo {
  key: string;
  description: string;
  audience: string;
  narrowestScope: string;
}

export interface MemberQuery extends PageQuery {
  status?: 'active' | 'suspended';
  departmentId?: string;
}

export interface GrantInput {
  roleId: string;
  scopeType: 'organization' | 'workspace' | 'department' | 'project';
  scopeId?: string | null;
}

export interface OrgApi {
  getOrganization(id: string): Promise<Organization>;
  /** A new organization; the caller (an owner of the current one) becomes its owner. */
  createOrganization(input: { name: string }): Promise<Organization>;
  updateOrganization(
    id: string,
    input: {
      name?: string;
      defaultLocale?: 'en' | 'ar';
      timeZone?: string;
      expectedUpdatedAt: string;
    },
  ): Promise<Organization>;
  transferOwnership(
    id: string,
    input: { successorMembershipId: string; confirm: string; demoteToRoleId?: string },
  ): Promise<{ ownerMembershipId: string }>;

  listDepartments(query?: PageQuery): Promise<Page<Department>>;
  createDepartment(input: {
    name: string;
    parentId?: string | null;
    managerMembershipId?: string | null;
  }): Promise<Department>;
  updateDepartment(
    id: string,
    input: {
      name?: string;
      parentId?: string | null;
      managerMembershipId?: string | null;
      expectedUpdatedAt: string;
    },
  ): Promise<Department>;
  deleteDepartment(id: string): Promise<void>;

  listTeams(query?: PageQuery & { departmentId?: string }): Promise<Page<Team>>;
  createTeam(input: { name: string; departmentId?: string | null }): Promise<Team>;
  updateTeam(
    id: string,
    input: { name?: string; departmentId?: string | null; expectedUpdatedAt: string },
  ): Promise<Team>;
  deleteTeam(id: string): Promise<void>;

  listMembers(query?: MemberQuery): Promise<Page<Member>>;
  updateMember(
    id: string,
    input: { departmentId: string | null; expectedUpdatedAt: string },
  ): Promise<Member>;
  suspendMember(id: string, reason?: string): Promise<Member>;
  reactivateMember(id: string): Promise<Member>;
  removeMember(id: string, reason?: string): Promise<void>;
  /** Flag `mcp.server`. */
  listMemberAiAccess(id: string): Promise<MemberAiAccess[]>;
  /** One of them, or all without `accessId`. */
  revokeMemberAiAccess(id: string, accessId?: string): Promise<{ revoked: number }>;
  listGrants(membershipId: string): Promise<Grant[]>;
  createGrant(membershipId: string, input: GrantInput): Promise<Grant>;
  revokeGrant(membershipId: string, grantId: string): Promise<void>;

  /** Whether the organization allows guest and client invitations (any member who may invite can ask). */
  invitationPolicy(orgId: string): Promise<{ allowGuestInvites: boolean }>;
  listRoles(): Promise<Role[]>;
  listPermissions(): Promise<PermissionInfo[]>;
  createRole(input: { name: string; permissions: string[] }): Promise<Role>;
  updateRole(
    id: string,
    input: { name?: string; permissions?: string[]; expectedUpdatedAt: string },
  ): Promise<Role>;
  deleteRole(id: string): Promise<void>;
}

/** An API failure in the consistent `{ error: { code, message, details?, correlationId } }` shape. */
export class OrgApiError extends Error {
  override readonly name = 'OrgApiError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly correlationId?: string,
  ) {
    super(message);
  }
}

export interface OrgTransport {
  /** Performs the request; resolves with the status and the parsed JSON body (undefined when empty). */
  request(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }>;
}

function toError(status: number, body: unknown): OrgApiError {
  const e = (
    body as
      | { error?: { code?: string; message?: string; details?: unknown; correlationId?: string } }
      | undefined
  )?.error;
  return new OrgApiError(
    status,
    e?.code ?? `HTTP_${status}`,
    e?.message ?? 'Request failed',
    e?.details,
    e?.correlationId,
  );
}

function qs(query: Record<string, string | number | undefined> | undefined): string {
  const entries = Object.entries(query ?? {}).filter(([, v]) => v !== undefined && v !== '');
  return entries.length
    ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}`
    : '';
}

export function createHttpOrgApi(transport: OrgTransport): OrgApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    throw toError(res.status, res.body);
  }
  const id = (v: string) => encodeURIComponent(v);
  return {
    getOrganization: (oid) => call('GET', `/organizations/${id(oid)}`),
    createOrganization: (input) => call('POST', '/organizations', input),
    updateOrganization: (oid, input) => call('PATCH', `/organizations/${id(oid)}`, input),
    transferOwnership: (oid, input) =>
      call('POST', `/organizations/${id(oid)}/transfer-ownership`, input),

    listDepartments: (q) => call('GET', `/departments${qs({ ...q })}`),
    createDepartment: (input) => call('POST', '/departments', input),
    updateDepartment: (did, input) => call('PATCH', `/departments/${id(did)}`, input),
    deleteDepartment: (did) => call('DELETE', `/departments/${id(did)}`),

    listTeams: (q) => call('GET', `/teams${qs({ ...q })}`),
    createTeam: (input) => call('POST', '/teams', input),
    updateTeam: (tid, input) => call('PATCH', `/teams/${id(tid)}`, input),
    deleteTeam: (tid) => call('DELETE', `/teams/${id(tid)}`),

    listMembers: (q) => call('GET', `/members${qs({ ...q })}`),
    updateMember: (mid, input) => call('PATCH', `/members/${id(mid)}`, input),
    suspendMember: (mid, reason) =>
      call('POST', `/members/${id(mid)}/suspend`, reason ? { reason } : {}),
    reactivateMember: (mid) => call('POST', `/members/${id(mid)}/reactivate`, {}),
    removeMember: (mid, reason) =>
      call('DELETE', `/members/${id(mid)}`, reason ? { reason } : undefined),
    listMemberAiAccess: async (mid) =>
      (await call<{ items: MemberAiAccess[] }>('GET', `/members/${id(mid)}/mcp-connections`)).items,
    revokeMemberAiAccess: (mid, accessId) =>
      call('POST', `/members/${id(mid)}/mcp-connections/revoke`, accessId ? { id: accessId } : {}),
    listGrants: (mid) => call('GET', `/memberships/${id(mid)}/grants`),
    createGrant: (mid, input) => call('POST', `/memberships/${id(mid)}/grants`, input),
    revokeGrant: (mid, gid) => call('DELETE', `/memberships/${id(mid)}/grants/${id(gid)}`),

    invitationPolicy: (oid) => call('GET', `/organizations/${id(oid)}/invitations/policy`),
    listRoles: async () => (await call<{ items: Role[] }>('GET', '/roles')).items,
    listPermissions: async () =>
      (await call<{ items: PermissionInfo[] }>('GET', '/permissions')).items,
    createRole: (input) => call('POST', '/roles', input),
    updateRole: (rid, input) => call('PATCH', `/roles/${id(rid)}`, input),
    deleteRole: (rid) => call('DELETE', `/roles/${id(rid)}`),
  };
}

/** Result shape returned by server actions (thrown errors are sanitized by Next in production). */
export type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: { status: number; code: string; message: string; details?: unknown } };

export async function toActionResult<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    if (e instanceof OrgApiError) {
      return {
        ok: false,
        error: { status: e.status, code: e.code, message: e.message, details: e.details },
      };
    }
    return {
      ok: false,
      error: { status: 503, code: 'UNAVAILABLE', message: 'The service is unavailable' },
    };
  }
}
