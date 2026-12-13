import type { INestApplication, Type } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  createDb,
  createSystemDb,
  type Membership,
  type Organization,
  type PrismaClient,
  type Role,
} from '@plan/database';
import type { DefaultRoleKey } from '@plan/permissions';
import {
  createApiClient,
  createFactories,
  createTestIssuer,
  seedTwoOrgs,
  type ApiClient,
  type Factories,
  type GrantScope,
  type TestIssuer,
  type TwoOrgsFixture,
  type UserHandle,
} from '@plan/testing';
import { AppModule } from '../app.module.js';
import { configureApp } from '../app.setup.js';
import { AUTH_CONFIG } from '../auth/auth.config.js';
import { MembershipService } from '../auth/membership.service.js';
import { DB } from '../database/database.module.js';
import type { Actor } from '../modules/organizations/actor.js';
import type { TestInfra } from './provided.js';

export interface TestOrg {
  org: Organization;
  roles: Record<DefaultRoleKey, Role>;
  owner: { user: UserHandle; membership: Membership };
  /** Adds a member holding `roleKey` (default scope: organization). */
  addMember(
    roleKey: DefaultRoleKey | string,
    options?: {
      scope?: GrantScope;
      departmentId?: string | null;
      status?: 'active' | 'suspended';
      label?: string;
    },
  ): Promise<{ user: UserHandle; membership: Membership }>;
}

export interface OrgAccessHarness {
  db: PrismaClient;
  systemDb: PrismaClient;
  factories: Factories;
  issuer: TestIssuer;
  fx: TwoOrgsFixture;
  memberships: MembershipService;
  app: INestApplication;
  api: ApiClient;
  /** The real acting context for a user in an org (read through the real membership service). */
  actor(orgId: string, user: UserHandle): Promise<Actor>;
  /** A brand new organization with its own default roles and one owner. */
  freshOrg(label?: string): Promise<TestOrg>;
  close(): Promise<void>;
}

/**
 * Boots the REAL API module stack (global AuthGuard + PermissionsGuard, RLS database)
 * with the org-access module, an in-process OIDC issuer and Org A / Org B fixtures
 * whose users are mapped to that issuer.
 */
export async function bootOrgAccess(
  infra: TestInfra,
  extra: { controllers?: Type<unknown>[] } = {},
): Promise<OrgAccessHarness> {
  const issuer = await createTestIssuer();
  const db = createDb({ connectionString: infra.appUrl, max: 8 });
  const systemDb = createSystemDb({ connectionString: infra.migratorUrl, max: 4 });
  const factories = createFactories(systemDb);
  const fx = await seedTwoOrgs(factories, { issuer: issuer.issuer });

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: extra.controllers ?? [],
  })
    .overrideProvider(DB)
    .useValue(db)
    .overrideProvider(AUTH_CONFIG)
    .useValue({ issuer: issuer.issuer, audience: issuer.audience, clockToleranceSeconds: 5 })
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.listen(0, '127.0.0.1');
  const baseUrl = (await app.getUrl()).replace('[::1]', '127.0.0.1');
  const memberships = new MembershipService(db);

  let n = 0;
  return {
    db,
    systemDb,
    factories,
    issuer,
    fx,
    memberships,
    app,
    api: createApiClient(`${baseUrl}/api/v1/`, { issuer }),
    async actor(orgId, user) {
      const active = await memberships.loadActiveOrganization(user.id, orgId);
      return {
        userId: user.id,
        organizationId: orgId,
        membershipId: active.membershipId,
        principal: active.principal,
        correlationId: `test-${++n}`,
      };
    },
    async freshOrg(label = 'Fresh') {
      const org = await factories.org({ name: `${label} ${Date.now()}-${++n}` });
      const roles = await factories.installDefaultRoles(org.id);
      const mk = async (roleKey: string, o: Parameters<TestOrg['addMember']>[1] = {}) => {
        const user = await factories.user({
          issuer: issuer.issuer,
          displayName: o.label ?? `${label} ${roleKey}`,
        });
        const membership = await factories.membership(org.id, user.id, {
          ...(o.departmentId !== undefined ? { departmentId: o.departmentId } : {}),
          ...(o.status ? { status: o.status } : {}),
        });
        await factories.grantRole(
          org.id,
          membership.id,
          roleKey,
          o.scope ?? { type: 'organization' },
        );
        return { user, membership };
      };
      return { org, roles, owner: await mk('owner'), addMember: mk };
    },
    async close() {
      await app.close();
      await Promise.all([db.$disconnect(), systemDb.$disconnect(), issuer.close()]);
    },
  };
}
