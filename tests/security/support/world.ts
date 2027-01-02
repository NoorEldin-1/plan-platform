/* eslint-disable @typescript-eslint/no-explicit-any */
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import {
  createApiClient,
  createFactories,
  createTestIssuer,
  seedTwoOrgs,
  type ActingClient,
  type ApiClient,
  type Factories,
  type TestIssuer,
  type TwoOrgsFixture,
  type UserHandle,
} from '@plan/testing';
import { createDb, createSystemDb, withSystem, type PrismaClient, type Tx } from '@plan/database';
import { startMockProvider, type MockProvider } from '@plan/social-connectors/mock-server';
import { FEATURE_FLAG_KEYS } from '@plan/types';
import pg from 'pg';
import { inject } from 'vitest';
import { createTestApp, type TestApp } from '../../../apps/api/src/testing/app.js';
import type { SecurityInfra } from './global-setup.js';

export const APP_URL = 'http://plan.security.test';

/**
 * The four callers every HTTP operation is replayed as (the brief's matrix), plus the legitimate owner of Org A who
 * arranges the fixtures:
 *  - anonymous      no bearer token at all (X-Org-Id of Org A)
 *  - foreignMember  a member of Org B naming Org A in X-Org-Id
 *  - noPermission   an active member of Org A without a single grant
 *  - foreignOwner   the owner of Org B acting in Org B, aiming at Org A's ids (path, query and body)
 */
export const PERSONAS = ['anonymous', 'foreignMember', 'noPermission', 'foreignOwner'] as const;
export type Persona = (typeof PERSONAS)[number];

export interface World {
  infra: SecurityInfra;
  api: TestApp;
  idp: TestIssuer;
  http: ApiClient;
  mock: MockProvider;
  fx: TwoOrgsFixture;
  /** Org A member without any role grant. */
  bare: { user: UserHandle; membershipId: string };
  appDb: PrismaClient;
  workerDb: PrismaClient;
  systemDb: PrismaClient;
  factories: Factories;
  /** Container superuser: sees every tenant (inspection only). */
  su: pg.Pool;
  as(user: UserHandle, orgId: string | null): ActingClient;
  persona(p: Persona): ActingClient;
  ownerA(): ActingClient;
  ownerB(): ActingClient;
  /** A platform operator under an active `audit.read` grant in Org A (created by `grantSupport`). */
  operator(): ActingClient;
  grantSupport(): Promise<void>;
  inOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const saved: Record<string, string | undefined> = {};
function setEnv(values: Record<string, string>): void {
  for (const [k, v] of Object.entries(values)) {
    if (!(k in saved)) saved[k] = process.env[k];
    process.env[k] = v;
  }
}
function restoreEnv(): void {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

export async function bootWorld(): Promise<World> {
  const infra = inject('security');
  const mock = await startMockProvider();
  setEnv({
    APP_URL,
    INVITATION_SEAL_KEY: 'security-invitation-seal-secret-0123456789',
    // Every feature on: a flagged route answering 404 FEATURE_DISABLED would hide what is behind it.
    FEATURE_FLAG_DEFAULTS: FEATURE_FLAG_KEYS.map((k) => `${k}=true`).join(','),
    FEATURE_FLAG_CACHE_TTL_MS: '0',
    VALKEY_URL: infra.valkeyUrl,
    S3_ENDPOINT: infra.storage.endpoint,
    S3_PUBLIC_ENDPOINT: infra.storage.publicEndpoint,
    S3_REGION: infra.storage.region,
    S3_BUCKET: infra.storage.bucket,
    S3_ACCESS_KEY: infra.storage.accessKey,
    S3_SECRET_KEY: infra.storage.secretKey,
    S3_FORCE_PATH_STYLE: 'true',
    SOCIAL_TOKEN_ENCRYPTION_KEYS: `t1:${randomBytes(32).toString('base64')}`,
    SOCIAL_MOCK_PROVIDER_URL: mock.url,
    // Answers, but is no One OS: a key can be tried, never accepted.
    ONE_OS_API_URL: mock.url,
    SOCIAL_MOCK_PROVIDER_TIMEOUT_MS: '1500',
    SOCIAL_CHECK_COOLDOWN_MS: '0',
    INVITE_RATE_LIMIT_PER_MINUTE: '100000',
    WEBHOOK_RATE_LIMIT_PER_MINUTE: '100000',
    METRICS_TOKEN: 'security-metrics-token',
  });

  const idp = await createTestIssuer();
  const api = await createTestApp(infra, {
    issuer: idp.issuer,
    audience: idp.audience,
    clockToleranceSeconds: 5,
  });
  const appDb = createDb({ connectionString: infra.appUrl, max: 4 });
  const workerDb = createDb({ connectionString: infra.workerUrl, max: 4 });
  const systemDb = createSystemDb({ connectionString: infra.migratorUrl, max: 4 });
  const factories = createFactories(systemDb);
  const fx = await seedTwoOrgs(factories, { issuer: idp.issuer });
  const bareUser = await factories.user({
    issuer: idp.issuer,
    email: `bare-${Date.now().toString(36)}@security.test`,
  });
  const operatorUser = await factories.user({
    issuer: idp.issuer,
    email: `operator-${Date.now().toString(36)}@security.test`,
  });
  const bareMembership = await factories.membership(fx.orgA.id, bareUser.id, {});
  const http = createApiClient(api.baseUrl, { issuer: idp });
  const su = new pg.Pool({ connectionString: infra.superUrl, max: 3 });

  const as = (user: UserHandle, orgId: string | null): ActingClient =>
    http.as(user, orgId, { claims: { email_verified: true } });
  const A = fx.orgA.id;
  const B = fx.orgB.id;

  return {
    infra,
    api,
    idp,
    http,
    mock,
    fx,
    bare: { user: bareUser, membershipId: bareMembership.id },
    appDb,
    workerDb,
    systemDb,
    factories,
    su,
    as,
    persona(p) {
      switch (p) {
        case 'anonymous':
          return http.anonymous(A);
        case 'foreignMember':
          return as(fx.orgB.users.employee, A);
        case 'noPermission':
          return as(bareUser, A);
        case 'foreignOwner':
          return as(fx.orgB.users.owner, B);
      }
    },
    ownerA: () => as(fx.orgA.users.owner, A),
    ownerB: () => as(fx.orgB.users.owner, B),
    operator: () =>
      http.as(operatorUser, A, {
        claims: { email_verified: true, realm_access: { roles: ['plan-platform-ops'] } },
      }),
    async grantSupport() {
      const now = new Date();
      await withSystem(
        (tx) =>
          tx.supportAccessGrant.create({
            data: {
              organizationId: A,
              requestedByUserId: operatorUser.id,
              reason: 'Security matrix',
              requestedScope: ['audit.read'],
              requestedHours: 4,
              status: 'active',
              scope: ['audit.read'],
              decidedByUserId: fx.orgA.users.owner.id,
              decidedAt: now,
              expiresAt: new Date(now.getTime() + 4 * 3_600_000),
            },
          }),
        { db: systemDb, context: { orgId: A } },
      );
    },
    inOrg: (orgId, fn) => withSystem(fn, { db: systemDb, context: { orgId } }),
    async close() {
      await api.close();
      await idp.close();
      await mock.close();
      await Promise.allSettled([
        appDb.$disconnect(),
        workerDb.$disconnect(),
        systemDb.$disconnect(),
        su.end(),
      ]);
      restoreEnv();
    },
  };
}

/** Rows as the superuser sees them (every tenant). */
export async function suQuery<T = any>(
  w: World,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await w.su.query(sql, params)).rows as T[];
}
