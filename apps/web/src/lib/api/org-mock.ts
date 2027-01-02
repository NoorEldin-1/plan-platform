/**
 * DEV TOOLS ONLY (see lib/dev-tools.ts): an in-memory implementation of {@link OrgApi} with the same rules as the
 * real API (stale versions, last owner, system roles, delegation) so the screens can be built and E2E-tested
 * without the API. `org.server.ts` only loads this module when `isDevToolsEnabled()` and the session is the mock.
 */
import {
  DEFAULT_ROLES,
  DEFAULT_ROLE_KEYS,
  PERMISSION_DEFINITIONS,
  PERMISSIONS,
} from '@plan/permissions';
import {
  OrgApiError,
  type Department,
  type Grant,
  type Member,
  type MemberQuery,
  type OrgApi,
  type Organization,
  type Page,
  type PageQuery,
  type PermissionInfo,
  type Role,
  type Team,
} from './org';

interface MockMember {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  status: 'active' | 'suspended';
  departmentId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface MockGrant {
  id: string;
  membershipId: string;
  roleId: string;
  scopeType: Grant['scopeType'];
  scopeId: string | null;
  grantedBy: string | null;
  createdAt: string;
  revoked: boolean;
}

interface Store {
  org: Organization;
  departments: Omit<Department, 'memberCount' | 'teamCount'>[];
  teams: Team[];
  members: MockMember[];
  roles: Omit<Role, 'memberCount'>[];
  grants: MockGrant[];
  seq: number;
  /** Membership of the acting (mock) user. */
  actor: string;
}

/** Cookie that selects an isolated mock data set (dev tools only, see org.server.ts). */
export const MOCK_NAMESPACE_COOKIE = 'plan-mock-ns';
export const sanitizeNamespace = (v: string | undefined): string =>
  (v ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40);

const STORES = Symbol.for('plan:mock-org-store');
type Registry = Map<string, Store>;
const registry = (): Registry => {
  const g = globalThis as unknown as Record<symbol, Registry | undefined>;
  return (g[STORES] ??= new Map());
};

const iso = (n: number) => new Date(Date.UTC(2026, 11, 1, 9, 0, 0) + n * 60_000).toISOString();
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function seed(orgId: string, orgName: string): Store {
  let n = 1;
  const roles = DEFAULT_ROLE_KEYS.map((key) => ({
    id: uuid(100 + n++),
    key,
    name: DEFAULT_ROLES[key].name,
    isSystem: true,
    permissions: [...DEFAULT_ROLES[key].permissions].sort() as string[],
    createdAt: iso(0),
    updatedAt: iso(0),
  }));
  const roleId = (key: string) => roles.find((r) => r.key === key)!.id;
  const departments = [
    {
      id: uuid(201),
      name: 'Engineering',
      parentId: null,
      managerMembershipId: uuid(302),
      createdAt: iso(1),
      updatedAt: iso(1),
    },
    {
      id: uuid(202),
      name: 'Marketing',
      parentId: null,
      managerMembershipId: uuid(305),
      createdAt: iso(2),
      updatedAt: iso(2),
    },
    {
      id: uuid(203),
      name: 'Platform',
      parentId: uuid(201),
      managerMembershipId: null,
      createdAt: iso(3),
      updatedAt: iso(3),
    },
  ];
  const people: [number, string, string, string | null, string, 'active' | 'suspended'][] = [
    [301, 'Layla Hassan', 'layla@acme.test', uuid(201), 'owner', 'active'],
    [302, 'Omar Nasser', 'omar@acme.test', uuid(201), 'department_manager', 'active'],
    [303, 'Sara Ibrahim', 'sara@acme.test', uuid(203), 'employee', 'active'],
    [304, 'Youssef Adel', 'youssef@acme.test', uuid(203), 'team_lead', 'active'],
    [305, 'Mona Khaled', 'mona@acme.test', uuid(202), 'marketing_manager', 'active'],
    [306, 'Karim Fouad', 'karim@acme.test', null, 'employee', 'suspended'],
    [307, 'Nour Salem', 'nour@acme.test', uuid(202), 'creator_designer', 'active'],
  ];
  const members: MockMember[] = people.map(([i, name, email, dept, , status]) => ({
    id: uuid(i),
    userId: uuid(i + 1000),
    email,
    displayName: name,
    status,
    departmentId: dept,
    createdAt: iso(i),
    updatedAt: iso(i),
  }));
  const grants: MockGrant[] = people.map(([i, , , dept, role]) => ({
    id: uuid(i + 2000),
    membershipId: uuid(i),
    roleId: roleId(role),
    scopeType: role === 'department_manager' && dept ? 'department' : 'organization',
    scopeId: role === 'department_manager' && dept ? dept : null,
    grantedBy: uuid(301),
    createdAt: iso(i),
    revoked: false,
  }));
  return {
    org: {
      id: orgId.split(':')[0]!,
      name: orgName,
      slug: 'acme',
      defaultLocale: 'en',
      timeZone: 'Africa/Cairo',
      status: 'active',
      memberCount: 0,
      createdAt: iso(0),
      updatedAt: iso(0),
    },
    departments,
    teams: [
      {
        id: uuid(401),
        name: 'Backend',
        departmentId: uuid(203),
        createdAt: iso(10),
        updatedAt: iso(10),
      },
      {
        id: uuid(402),
        name: 'Content',
        departmentId: uuid(202),
        createdAt: iso(11),
        updatedAt: iso(11),
      },
      {
        id: uuid(403),
        name: 'Design guild',
        departmentId: null,
        createdAt: iso(12),
        updatedAt: iso(12),
      },
    ],
    members,
    roles,
    grants,
    seq: 1000,
    actor: uuid(301),
  };
}

const err = (status: number, code: string, message: string, details?: unknown): never => {
  throw new OrgApiError(status, code, message, details);
};

function page<T extends { createdAt: string; id: string }>(rows: T[], q: PageQuery = {}): Page<T> {
  const sorted = [...rows].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  const start = q.cursor ? sorted.findIndex((r) => r.id === q.cursor) + 1 : 0;
  const limit = q.limit ?? 25;
  const items = sorted.slice(start, start + limit);
  const more = start + limit < sorted.length;
  return { items, nextCursor: more && items.length ? items[items.length - 1]!.id : null };
}

const match = (q: string | undefined, ...fields: string[]) =>
  !q || fields.some((f) => f.toLowerCase().includes(q.toLowerCase()));

/** One store per organization id, kept for the lifetime of the dev server. */
export function createMockOrgApi(orgId: string, orgName = 'Acme'): OrgApi {
  const reg = registry();
  let s = reg.get(orgId);
  if (!s) reg.set(orgId, (s = seed(orgId, orgName)));
  const st = s;
  const now = () => new Date(Date.now()).toISOString();
  const nextId = () => uuid(++st.seq);
  const stale = (current: string, expected: string): void => {
    if (current !== expected)
      err(409, 'STALE_VERSION', 'Changed by someone else; reload and retry');
  };
  const role = (id: string) =>
    st.roles.find((r) => r.id === id) ?? err(404, 'NOT_FOUND', 'Role not found');
  const member = (id: string) =>
    st.members.find((m) => m.id === id) ?? err(404, 'NOT_FOUND', 'Member not found');
  const roleOf = (g: MockGrant) => role(g.roleId);
  const live = (mid: string) => st.grants.filter((g) => g.membershipId === mid && !g.revoked);
  const isOwnerGrant = (g: MockGrant) =>
    roleOf(g).permissions.includes('org.transfer_ownership') || roleOf(g).key === 'owner';
  const activeOwners = () =>
    st.members.filter(
      (m) =>
        m.status === 'active' &&
        live(m.id).some((g) => g.scopeType === 'organization' && isOwnerGrant(g)),
    );
  const keepsOwner = (action: () => void) => {
    const before = activeOwners().length;
    const snapshot = JSON.stringify([st.members, st.grants, st.roles]);
    action();
    if (before > 0 && activeOwners().length === 0) {
      const [m, g, r] = JSON.parse(snapshot) as [MockMember[], MockGrant[], Store['roles']];
      st.members = m;
      st.grants = g;
      st.roles = r;
      err(409, 'LAST_OWNER', 'The last active owner cannot be removed, suspended or demoted');
    }
  };
  const actorIsOwner = () => activeOwners().some((m) => m.id === st.actor);

  const toMember = (m: MockMember): Member => ({
    ...m,
    departmentName: st.departments.find((d) => d.id === m.departmentId)?.name ?? null,
    roles: live(m.id).map((g) => ({
      grantId: g.id,
      roleId: g.roleId,
      key: roleOf(g).key,
      name: roleOf(g).name,
      scopeType: g.scopeType,
      scopeId: g.scopeId,
    })),
  });
  const toDept = (d: Store['departments'][number]): Department => ({
    ...d,
    memberCount: st.members.filter((m) => m.departmentId === d.id).length,
    teamCount: st.teams.filter((t) => t.departmentId === d.id).length,
  });
  const toRole = (r: Store['roles'][number]): Role => ({
    ...r,
    memberCount: st.grants.filter((g) => g.roleId === r.id && !g.revoked).length,
  });
  const toGrant = (g: MockGrant): Grant => ({
    id: g.id,
    roleId: g.roleId,
    roleKey: roleOf(g).key,
    roleName: roleOf(g).name,
    scopeType: g.scopeType,
    scopeId: g.scopeId,
    grantedByMembershipId: g.grantedBy,
    createdAt: g.createdAt,
  });
  const orgOnly = (id: string) =>
    id === st.org.id ? st.org : err(404, 'NOT_FOUND', 'Organization not found');
  const actorHolds = (perms: string[]) => {
    const mine = new Set(live(st.actor).flatMap((g) => roleOf(g).permissions));
    return perms.filter((p) => !mine.has(p));
  };
  const hasName = (name: string) =>
    name.trim()
      ? name.trim()
      : err(422, 'VALIDATION_FAILED', 'The request is not valid', {
          fields: { name: ['required'] },
        });

  return {
    async getOrganization(id) {
      orgOnly(id);
      return { ...st.org, memberCount: st.members.filter((m) => m.status === 'active').length };
    },
    async updateOrganization(id, input) {
      orgOnly(id);
      stale(st.org.updatedAt, input.expectedUpdatedAt);
      const { expectedUpdatedAt: _e, ...changes } = input;
      void _e;
      st.org = { ...st.org, ...changes, updatedAt: now() };
      return { ...st.org };
    },
    async createOrganization() {
      // The in-memory mock models one organization; creating another needs the real API.
      return err(501, 'NOT_IMPLEMENTED', 'Creating organizations needs the real API');
    },
    async transferOwnership(id, input) {
      orgOnly(id);
      if (!actorIsOwner()) err(403, 'FORBIDDEN', 'Access denied');
      if (input.confirm !== 'TRANSFER') err(422, 'VALIDATION_FAILED', 'The request is not valid');
      const succ = member(input.successorMembershipId);
      if (succ.id === st.actor || succ.status !== 'active')
        err(
          409,
          'SUCCESSOR_INVALID',
          'The successor must be an active member and a different person',
        );
      const owner = st.roles.find((r) => r.key === 'owner')!;
      if (!live(succ.id).some((g) => g.roleId === owner.id)) {
        st.grants.push({
          id: nextId(),
          membershipId: succ.id,
          roleId: owner.id,
          scopeType: 'organization',
          scopeId: null,
          grantedBy: st.actor,
          createdAt: now(),
          revoked: false,
        });
      }
      for (const g of live(st.actor)) if (g.roleId === owner.id) g.revoked = true;
      if (input.demoteToRoleId) {
        st.grants.push({
          id: nextId(),
          membershipId: st.actor,
          roleId: role(input.demoteToRoleId).id,
          scopeType: 'organization',
          scopeId: null,
          grantedBy: st.actor,
          createdAt: now(),
          revoked: false,
        });
      }
      return { ownerMembershipId: succ.id };
    },

    async listDepartments(q) {
      const p = page(
        st.departments.filter((d) => match(q?.q, d.name)),
        q,
      );
      return { items: p.items.map(toDept), nextCursor: p.nextCursor };
    },
    async createDepartment(input) {
      if (input.parentId && !st.departments.some((d) => d.id === input.parentId))
        err(422, 'REFERENCE_INVALID', 'The parent department does not exist');
      const d = {
        id: nextId(),
        name: hasName(input.name),
        parentId: input.parentId ?? null,
        managerMembershipId: input.managerMembershipId ?? null,
        createdAt: now(),
        updatedAt: now(),
      };
      st.departments.push(d);
      return toDept(d);
    },
    async updateDepartment(id, input) {
      const d =
        st.departments.find((x) => x.id === id) ?? err(404, 'NOT_FOUND', 'Department not found');
      stale(d.updatedAt, input.expectedUpdatedAt);
      if (input.parentId) {
        let cur: string | null = input.parentId;
        while (cur) {
          if (cur === id) err(422, 'DEPARTMENT_CYCLE', 'A department cannot sit under itself');
          cur = st.departments.find((x) => x.id === cur)?.parentId ?? null;
        }
      }
      if (input.name !== undefined) d.name = hasName(input.name);
      if (input.parentId !== undefined) d.parentId = input.parentId;
      if (input.managerMembershipId !== undefined)
        d.managerMembershipId = input.managerMembershipId;
      d.updatedAt = now();
      return toDept(d);
    },
    async deleteDepartment(id) {
      const d =
        st.departments.find((x) => x.id === id) ?? err(404, 'NOT_FOUND', 'Department not found');
      const dep = toDept(d);
      const children = st.departments.filter((x) => x.parentId === id).length;
      if (dep.memberCount + dep.teamCount + children > 0)
        err(409, 'NOT_EMPTY', 'The department still has members, teams or sub-departments', {
          members: dep.memberCount,
          teams: dep.teamCount,
          children,
        });
      st.departments = st.departments.filter((x) => x.id !== id);
    },

    async listTeams(q) {
      return page(
        st.teams.filter(
          (t) => match(q?.q, t.name) && (!q?.departmentId || t.departmentId === q.departmentId),
        ),
        q,
      );
    },
    async createTeam(input) {
      if (input.departmentId && !st.departments.some((d) => d.id === input.departmentId))
        err(422, 'REFERENCE_INVALID', 'The department does not exist');
      const t: Team = {
        id: nextId(),
        name: hasName(input.name),
        departmentId: input.departmentId ?? null,
        createdAt: now(),
        updatedAt: now(),
      };
      st.teams.push(t);
      return t;
    },
    async updateTeam(id, input) {
      const t = st.teams.find((x) => x.id === id) ?? err(404, 'NOT_FOUND', 'Team not found');
      stale(t.updatedAt, input.expectedUpdatedAt);
      if (input.name !== undefined) t.name = hasName(input.name);
      if (input.departmentId !== undefined) t.departmentId = input.departmentId;
      t.updatedAt = now();
      return { ...t };
    },
    async deleteTeam(id) {
      if (!st.teams.some((x) => x.id === id)) err(404, 'NOT_FOUND', 'Team not found');
      st.teams = st.teams.filter((x) => x.id !== id);
    },

    async listMembers(q: MemberQuery = {}) {
      const rows = st.members.filter(
        (m) =>
          (!q.status || m.status === q.status) &&
          (!q.departmentId || m.departmentId === q.departmentId) &&
          match(q.q, m.displayName, m.email),
      );
      const p = page(rows, q);
      return { items: p.items.map(toMember), nextCursor: p.nextCursor };
    },
    async updateMember(id, input) {
      const m = member(id);
      if (input.departmentId && !st.departments.some((d) => d.id === input.departmentId))
        err(422, 'REFERENCE_INVALID', 'The department does not exist');
      m.departmentId = input.departmentId;
      m.updatedAt = now();
      return toMember(m);
    },
    async suspendMember(id) {
      const m = member(id);
      if (m.id === st.actor) err(409, 'CANNOT_TARGET_SELF', 'You cannot suspend yourself');
      if (m.status === 'suspended') err(409, 'INVALID_STATE', 'The member is already suspended');
      if (activeOwners().some((o) => o.id === id) && !actorIsOwner())
        err(403, 'OWNER_PROTECTED', 'Only an owner can change another owner');
      keepsOwner(() => {
        m.status = 'suspended';
        m.updatedAt = now();
      });
      return toMember(m);
    },
    async reactivateMember(id) {
      const m = member(id);
      if (m.status === 'active') err(409, 'INVALID_STATE', 'The member is already active');
      m.status = 'active';
      m.updatedAt = now();
      return toMember(m);
    },
    async removeMember(id) {
      const m = member(id);
      if (m.id === st.actor) err(409, 'CANNOT_TARGET_SELF', 'You cannot remove yourself');
      if (activeOwners().some((o) => o.id === id) && !actorIsOwner())
        err(403, 'OWNER_PROTECTED', 'Only an owner can change another owner');
      keepsOwner(() => {
        st.members = st.members.filter((x) => x.id !== id);
        st.grants = st.grants.filter((g) => g.membershipId !== id);
      });
    },
    async listMemberAiAccess(mid) {
      member(mid);
      return [];
    },
    async revokeMemberAiAccess(mid) {
      member(mid);
      return { revoked: 0 };
    },
    async listGrants(mid) {
      member(mid);
      return live(mid).map(toGrant);
    },
    async createGrant(mid, input) {
      member(mid);
      const r = role(input.roleId);
      if (input.scopeType !== 'organization' && !input.scopeId)
        err(422, 'VALIDATION_FAILED', 'The request is not valid', {
          fields: { scopeId: ['required'] },
        });
      if (input.scopeType === 'department' && !st.departments.some((d) => d.id === input.scopeId))
        err(422, 'REFERENCE_INVALID', 'The department does not exist');
      const missing = actorHolds(r.permissions);
      if (missing.length)
        err(403, 'DELEGATION_DENIED', 'You cannot grant this role at this scope', {
          reason: 'grant_exceeds_granter',
          missingPermissions: missing,
        });
      if (
        live(mid).some(
          (g) =>
            g.roleId === r.id &&
            g.scopeType === input.scopeType &&
            g.scopeId === (input.scopeId ?? null),
        )
      )
        err(409, 'GRANT_EXISTS', 'The member already holds this role at this scope');
      const g: MockGrant = {
        id: nextId(),
        membershipId: mid,
        roleId: r.id,
        scopeType: input.scopeType,
        scopeId: input.scopeType === 'organization' ? null : (input.scopeId ?? null),
        grantedBy: st.actor,
        createdAt: now(),
        revoked: false,
      };
      st.grants.push(g);
      return toGrant(g);
    },
    async revokeGrant(mid, gid) {
      const g =
        st.grants.find((x) => x.id === gid && x.membershipId === mid && !x.revoked) ??
        err(404, 'NOT_FOUND', 'Grant not found');
      const missing = actorHolds(roleOf(g).permissions);
      if (missing.length)
        err(403, 'DELEGATION_DENIED', 'You cannot revoke this grant', {
          reason: 'grant_exceeds_granter',
          missingPermissions: missing,
        });
      keepsOwner(() => {
        g.revoked = true;
      });
    },

    async invitationPolicy() {
      return { allowGuestInvites: true };
    },

    async listRoles() {
      return [...st.roles]
        .sort((a, b) => Number(b.isSystem) - Number(a.isSystem) || a.name.localeCompare(b.name))
        .map(toRole);
    },
    async listPermissions(): Promise<PermissionInfo[]> {
      return PERMISSIONS.map((key) => ({
        key,
        description: PERMISSION_DEFINITIONS[key].description,
        audience: PERMISSION_DEFINITIONS[key].audience,
        narrowestScope: PERMISSION_DEFINITIONS[key].narrowestScope,
      }));
    },
    async createRole(input) {
      const unknown = input.permissions.filter(
        (p) => !(PERMISSIONS as readonly string[]).includes(p),
      );
      if (unknown.length)
        err(422, 'UNKNOWN_PERMISSION', 'Unknown permission keys', { permissions: unknown });
      const missing = actorHolds(input.permissions);
      if (missing.length)
        err(403, 'DELEGATION_DENIED', 'You cannot define a role with permissions you do not hold', {
          reason: 'grant_exceeds_granter',
          missingPermissions: missing,
        });
      const r = {
        id: nextId(),
        key: `custom_${st.seq}`,
        name: hasName(input.name),
        isSystem: false,
        permissions: [...new Set(input.permissions)].sort(),
        createdAt: now(),
        updatedAt: now(),
      };
      st.roles.push(r);
      return toRole(r);
    },
    async updateRole(id, input) {
      const r = role(id);
      if (r.isSystem) err(409, 'SYSTEM_ROLE_IMMUTABLE', 'System roles cannot be changed');
      stale(r.updatedAt, input.expectedUpdatedAt);
      const missing = actorHolds(input.permissions ?? []);
      if (missing.length)
        err(403, 'DELEGATION_DENIED', 'You cannot edit a role with permissions you do not hold', {
          reason: 'grant_exceeds_granter',
          missingPermissions: missing,
        });
      keepsOwner(() => {
        if (input.name !== undefined) r.name = hasName(input.name);
        if (input.permissions) r.permissions = [...new Set(input.permissions)].sort();
        r.updatedAt = now();
      });
      return toRole(r);
    },
    async deleteRole(id) {
      const r = role(id);
      if (r.isSystem) err(409, 'SYSTEM_ROLE_IMMUTABLE', 'System roles cannot be deleted');
      if (toRole(r).memberCount > 0)
        err(409, 'ROLE_IN_USE', 'The role is still granted to members', {
          grants: toRole(r).memberCount,
        });
      st.roles = st.roles.filter((x) => x.id !== id);
    },
  };
}
