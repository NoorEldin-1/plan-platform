import { createHash } from 'node:crypto';
import {
  withSystem,
  type Department,
  type Invitation,
  type Membership,
  type MembershipRoleGrant,
  type MembershipStatus,
  type Organization,
  type OrganizationStatus,
  type PrismaClient,
  type Role,
  type ScopeType,
  type Team,
  type User,
  type Workspace,
} from '@plan/database';
import {
  DEFAULT_ROLES,
  DEFAULT_ROLE_KEYS,
  PERMISSIONS,
  type DefaultRoleKey,
} from '@plan/permissions';
import { newId, uniq } from './ids.js';

export const DEFAULT_TEST_ISSUER = 'http://issuer.test';

/** A user plus what a test needs to sign in as them. */
export interface UserHandle {
  id: string;
  /** OIDC subject (`sub` claim). */
  sub: string;
  email: string;
  displayName: string;
  /** OIDC issuer stored on the user row. */
  issuer: string;
  user: User;
}

export interface OrgOptions {
  name?: string;
  slug?: string;
  status?: OrganizationStatus;
  /** Install the default system roles (owner, executive, ...). Default true. */
  defaultRoles?: boolean;
}

export interface UserOptions {
  email?: string;
  displayName?: string;
  /** OIDC issuer; use the test issuer's URL when the user will call the API. */
  issuer?: string;
  sub?: string;
  locale?: string;
}

export interface MembershipOptions {
  status?: MembershipStatus;
  departmentId?: string | null;
  reportsToMembershipId?: string | null;
}

export interface GrantScope {
  type: ScopeType;
  /** Required for every scope type except `organization`. */
  id?: string;
}

export interface GrantOptions {
  grantedByMembershipId?: string | null;
  revokedAt?: Date | null;
}

export interface InvitationOptions {
  email?: string;
  /** Default 'employee'. */
  roleKey?: string;
  invitedByMembershipId?: string | null;
  expiresAt?: Date;
  acceptedAt?: Date | null;
  acceptedByUserId?: string | null;
  revokedAt?: Date | null;
}

export interface CreatedInvitation {
  invitation: Invitation;
  /** Plain token; only its sha-256 is stored. */
  token: string;
  tokenHash: string;
}

export interface CustomRoleOptions {
  key?: string;
  name?: string;
  /** Permission keys; they must exist in the permissions table (all catalogue keys do). */
  permissions?: readonly string[];
}

export interface Factories {
  org(options?: OrgOptions): Promise<Organization>;
  workspace(orgId: string, options?: { name?: string }): Promise<Workspace>;
  department(
    orgId: string,
    options?: { name?: string; parentId?: string | null; managerMembershipId?: string | null },
  ): Promise<Department>;
  team(orgId: string, options?: { name?: string; departmentId?: string | null }): Promise<Team>;
  user(options?: UserOptions): Promise<UserHandle>;
  membership(orgId: string, userId: string, options?: MembershipOptions): Promise<Membership>;
  /** Installs the default system roles in an org (idempotent). */
  installDefaultRoles(orgId: string): Promise<Record<DefaultRoleKey, Role>>;
  /** Creates a custom (non-system) role. */
  role(orgId: string, options?: CustomRoleOptions): Promise<Role>;
  roleByKey(orgId: string, key: string): Promise<Role>;
  /** Grants a role (by key or id) to a membership at any scope. */
  grantRole(
    orgId: string,
    membershipId: string,
    role: string,
    scope?: GrantScope,
    options?: GrantOptions,
  ): Promise<MembershipRoleGrant>;
  invitation(orgId: string, options?: InvitationOptions): Promise<CreatedInvitation>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const sha256Hex = (s: string): string => createHash('sha256').update(s).digest('hex');

/** Typed fixture factories. Rows are written as plan_migrator via withSystem (tenant context set per org). */
export function createFactories(systemDb: PrismaClient): Factories {
  const sys = <T>(fn: Parameters<typeof withSystem<T>>[0], orgId?: string): Promise<T> =>
    withSystem(fn, { db: systemDb, ...(orgId ? { context: { orgId } } : {}) });

  let permissionsReady: Promise<Map<string, string>> | undefined;
  const ensurePermissions = (): Promise<Map<string, string>> => {
    permissionsReady ??= sys(async (tx) => {
      await tx.permission.createMany({
        data: PERMISSIONS.map((key) => ({ key, description: key })),
        skipDuplicates: true,
      });
      const rows = await tx.permission.findMany({ where: { key: { in: [...PERMISSIONS] } } });
      return new Map(rows.map((r) => [r.key, r.id]));
    });
    return permissionsReady;
  };

  async function createRole(
    orgId: string,
    key: string,
    name: string,
    permissions: readonly string[],
    isSystem: boolean,
  ): Promise<Role> {
    const permIds = await ensurePermissions();
    return sys(async (tx) => {
      const role = await tx.role.create({ data: { organizationId: orgId, key, name, isSystem } });
      await tx.rolePermission.createMany({
        data: permissions.map((p) => {
          const permissionId = permIds.get(p);
          if (!permissionId) throw new Error(`unknown permission key: ${p}`);
          return { organizationId: orgId, roleId: role.id, permissionId };
        }),
      });
      return role;
    }, orgId);
  }

  const factories: Factories = {
    async org(options = {}) {
      const suffix = uniq();
      const id = newId();
      const org = await sys(
        (tx) =>
          tx.organization.create({
            data: {
              id,
              name: options.name ?? `Org ${suffix}`,
              slug: options.slug ?? `org-${suffix}`,
              ...(options.status ? { status: options.status } : {}),
            },
          }),
        id,
      );
      if (options.defaultRoles !== false) await factories.installDefaultRoles(org.id);
      return org;
    },

    workspace: (orgId, options = {}) =>
      sys(
        (tx) =>
          tx.workspace.create({
            data: { organizationId: orgId, name: options.name ?? `Workspace ${uniq()}` },
          }),
        orgId,
      ),

    department: (orgId, options = {}) =>
      sys(
        (tx) =>
          tx.department.create({
            data: {
              organizationId: orgId,
              name: options.name ?? `Department ${uniq()}`,
              parentId: options.parentId ?? null,
              managerMembershipId: options.managerMembershipId ?? null,
            },
          }),
        orgId,
      ),

    team: (orgId, options = {}) =>
      sys(
        (tx) =>
          tx.team.create({
            data: {
              organizationId: orgId,
              name: options.name ?? `Team ${uniq()}`,
              departmentId: options.departmentId ?? null,
            },
          }),
        orgId,
      ),

    async user(options = {}) {
      const suffix = uniq();
      const issuer = options.issuer ?? DEFAULT_TEST_ISSUER;
      const sub = options.sub ?? `sub-${suffix}`;
      const email = options.email ?? `user-${suffix}@example.test`;
      const displayName = options.displayName ?? `User ${suffix}`;
      const user = await sys((tx) =>
        tx.user.create({
          data: {
            oidcIssuer: issuer,
            oidcSubject: sub,
            email,
            displayName,
            ...(options.locale ? { locale: options.locale } : {}),
          },
        }),
      );
      return { id: user.id, sub, email, displayName, issuer, user };
    },

    membership: (orgId, userId, options = {}) =>
      sys(
        (tx) =>
          tx.membership.create({
            data: {
              organizationId: orgId,
              userId,
              ...(options.status ? { status: options.status } : {}),
              departmentId: options.departmentId ?? null,
              reportsToMembershipId: options.reportsToMembershipId ?? null,
            },
          }),
        orgId,
      ),

    async installDefaultRoles(orgId) {
      const existing = await sys((tx) => tx.role.findMany({ where: { isSystem: true } }), orgId);
      const byKey = new Map(existing.map((r) => [r.key, r]));
      for (const key of DEFAULT_ROLE_KEYS) {
        if (byKey.has(key)) continue;
        const def = DEFAULT_ROLES[key];
        byKey.set(key, await createRole(orgId, key, def.name, def.permissions, true));
      }
      return Object.fromEntries(DEFAULT_ROLE_KEYS.map((k) => [k, byKey.get(k) as Role])) as Record<
        DefaultRoleKey,
        Role
      >;
    },

    role(orgId, options = {}) {
      const key = options.key ?? `custom_${uniq()}`;
      return createRole(orgId, key, options.name ?? key, options.permissions ?? [], false);
    },

    async roleByKey(orgId, key) {
      const role = await sys(
        (tx) => tx.role.findFirst({ where: { organizationId: orgId, key } }),
        orgId,
      );
      if (!role) throw new Error(`role "${key}" not found in org ${orgId}`);
      return role;
    },

    async grantRole(orgId, membershipId, role, scope = { type: 'organization' }, options = {}) {
      if (scope.type !== 'organization' && !scope.id)
        throw new Error(`scope "${scope.type}" needs an id`);
      const roleId = UUID_RE.test(role) ? role : (await factories.roleByKey(orgId, role)).id;
      return sys(
        (tx) =>
          tx.membershipRoleGrant.create({
            data: {
              organizationId: orgId,
              membershipId,
              roleId,
              scopeType: scope.type,
              scopeId: scope.type === 'organization' ? null : (scope.id ?? null),
              grantedByMembershipId: options.grantedByMembershipId ?? null,
              revokedAt: options.revokedAt ?? null,
            },
          }),
        orgId,
      );
    },

    async invitation(orgId, options = {}) {
      const role = await factories.roleByKey(orgId, options.roleKey ?? 'employee');
      const token = `invite-${uniq()}${uniq()}`;
      const tokenHash = sha256Hex(token);
      const invitation = await sys(
        (tx) =>
          tx.invitation.create({
            data: {
              organizationId: orgId,
              email: options.email ?? `invitee-${uniq()}@example.test`,
              roleId: role.id,
              tokenHash,
              invitedByMembershipId: options.invitedByMembershipId ?? null,
              expiresAt: options.expiresAt ?? new Date(Date.now() + 7 * 24 * 3600 * 1000),
              acceptedAt: options.acceptedAt ?? null,
              acceptedByUserId: options.acceptedByUserId ?? null,
              revokedAt: options.revokedAt ?? null,
            },
          }),
        orgId,
      );
      return { invitation, token, tokenHash };
    },
  };
  return factories;
}
