import type { Department, Membership, Organization, Role, Team, Workspace } from '@plan/database';
import { DEFAULT_ROLE_KEYS, type DefaultRoleKey } from '@plan/permissions';
import { DEFAULT_TEST_ISSUER, type Factories, type UserHandle } from './factories.js';

/** One seeded organization: structure plus a member user per default role. */
export interface OrgFixture {
  org: Organization;
  id: string;
  workspace: Workspace;
  department: Department;
  team: Team;
  /** Every default role from @plan/permissions as a member user: fx.orgA.users.owner. */
  users: Record<DefaultRoleKey, UserHandle>;
  memberships: Record<DefaultRoleKey, Membership>;
  roles: Record<DefaultRoleKey, Role>;
}

export interface TwoOrgsFixture {
  orgA: OrgFixture;
  orgB: OrgFixture;
}

export interface SeedTwoOrgsOptions {
  /** OIDC issuer stored on the users; pass createTestIssuer().issuer when they will call the API. */
  issuer?: string;
}

async function seedOrg(f: Factories, label: string, issuer: string): Promise<OrgFixture> {
  const org = await f.org({ name: `${label} ${Date.now()}` });
  const roles = await f.installDefaultRoles(org.id);
  const workspace = await f.workspace(org.id);
  const department = await f.department(org.id);
  const team = await f.team(org.id, { departmentId: department.id });

  const users = {} as Record<DefaultRoleKey, UserHandle>;
  const memberships = {} as Record<DefaultRoleKey, Membership>;
  for (const key of DEFAULT_ROLE_KEYS) {
    const handle = await f.user({
      issuer,
      email: `${key}@${org.slug}.test`,
      displayName: `${label} ${key}`,
    });
    const membership = await f.membership(org.id, handle.id, { departmentId: department.id });
    await f.grantRole(org.id, membership.id, roles[key].id, { type: 'organization' });
    users[key] = handle;
    memberships[key] = membership;
  }
  return { org, id: org.id, workspace, department, team, users, memberships, roles };
}

/**
 * Two isolated organizations (Org A, Org B), each with one member user per
 * default role (granted at organization scope). Names are unique per call, so it
 * is safe to call repeatedly against the same database.
 */
export async function seedTwoOrgs(
  source: Factories | { factories: Factories },
  options: SeedTwoOrgsOptions = {},
): Promise<TwoOrgsFixture> {
  const f = 'factories' in source ? source.factories : source;
  const issuer = options.issuer ?? DEFAULT_TEST_ISSUER;
  const orgA = await seedOrg(f, 'Org A', issuer);
  const orgB = await seedOrg(f, 'Org B', issuer);
  return { orgA, orgB };
}
