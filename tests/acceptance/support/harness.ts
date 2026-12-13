/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  createApiClient,
  createFactories,
  createTestIssuer,
  seedTwoOrgs,
  type ActingClient,
  type ApiClient,
  type ApiResponse,
  type Factories,
  type TestIssuer,
  type TwoOrgsFixture,
  type UserHandle,
} from '@plan/testing';
import { createDb, createSystemDb, withSystem, type PrismaClient, type Tx } from '@plan/database';
import type { PinoLogger } from '@plan/observability';
import { expect, inject } from 'vitest';
import { createTestApp, type TestApp } from '../../../apps/api/src/testing/app.js';

/** Public origin the invitation links are built from (the e-mail the invitee receives points here). */
export const APP_URL = 'http://plan.acceptance.test';
const SEAL_SECRET = 'acceptance-invitation-seal-secret-0123456789';

export interface World {
  /** The real Nest application, listening on a random local port. */
  api: TestApp;
  /** Local OIDC issuer that mints the bearer tokens the API verifies. */
  idp: TestIssuer;
  http: ApiClient;
  /** plan_app: what the API and workers connect as (RLS enforced). */
  appDb: PrismaClient;
  /** plan_worker: what the background worker connects as (RLS enforced, minimal grants). */
  workerDb: PrismaClient;
  /** plan_migrator: arranging and inspecting state only. */
  systemDb: PrismaClient;
  factories: Factories;
  /** Org A and Org B, one user per default role in each. */
  fx: TwoOrgsFixture;
  /** Seeds one more pair of untouched organizations (Org A / Org B) for tests that count rows. */
  freshTenants(): Promise<TwoOrgsFixture>;
  /** Acts as `user` inside `orgId` with a verified e-mail claim. */
  as(user: UserHandle, orgId: string | null): ActingClient;
  /** A person the platform has never seen: signs in with a fresh OIDC identity. */
  newcomer(email: string, options?: { emailVerified?: boolean; name?: string }): Newcomer;
  /** Runs `fn` as plan_migrator inside `orgId`'s tenant context (RLS applies to the migrator too). */
  inOrg<T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface Newcomer {
  sub: string;
  email: string;
  /** Acting client. `orgId` null means identity-only (no X-Org-Id), which is what invitation routes use. */
  client(orgId?: string | null): ActingClient;
}

let counter = 0;

/** Boots the real API against the shared test database and seeds two isolated organizations. */
export async function bootWorld(options: { apiLogger?: PinoLogger } = {}): Promise<World> {
  process.env.APP_URL = APP_URL;
  process.env.INVITATION_SEAL_KEY = SEAL_SECRET;
  const infra = inject('infra');

  const idp = await createTestIssuer();
  const api = await createTestApp(
    infra,
    { issuer: idp.issuer, audience: idp.audience, clockToleranceSeconds: 5 },
    options.apiLogger ? { logger: options.apiLogger } : {},
  );
  const appDb = createDb({ connectionString: infra.appUrl, max: 5 });
  const workerDb = createDb({ connectionString: infra.workerUrl, max: 3 });
  const systemDb = createSystemDb({ connectionString: infra.migratorUrl, max: 5 });
  const factories = createFactories(systemDb);
  const fx = await seedTwoOrgs(factories, { issuer: idp.issuer });
  const http = createApiClient(api.baseUrl, { issuer: idp });

  return {
    api,
    idp,
    http,
    appDb,
    workerDb,
    systemDb,
    factories,
    fx,
    freshTenants: () => seedTwoOrgs(factories, { issuer: idp.issuer }),
    as: (user, orgId) => http.as(user, orgId, { claims: { email_verified: true } }),
    newcomer(email, options = {}) {
      counter += 1;
      const sub = `acceptance-newcomer-${Date.now().toString(36)}-${counter}`;
      return {
        sub,
        email,
        client: (orgId = null) => mintClient(http, idp, { sub, email, ...options }, orgId),
      };
    },
    inOrg: (orgId, fn) => withSystem(fn, { db: systemDb, context: { orgId } }),
    async close() {
      await api.close();
      await idp.close();
      await appDb.$disconnect();
      await workerDb.$disconnect();
      await systemDb.$disconnect();
    },
  };
}

function mintClient(
  http: ApiClient,
  idp: TestIssuer,
  who: { sub: string; email: string; emailVerified?: boolean; name?: string },
  orgId: string | null,
): ActingClient {
  const handle = {
    id: who.sub,
    sub: who.sub,
    email: who.email,
    displayName: who.name ?? who.email.split('@')[0] ?? who.email,
    issuer: idp.issuer,
    user: undefined as never,
  } satisfies UserHandle;
  return http.as(handle, orgId, { claims: { email_verified: who.emailVerified ?? true } });
}

// ---------------------------------------------------------------------------
// Response helpers
// ---------------------------------------------------------------------------

/** Untyped JSON body of a response. */
export const bodyOf = (res: ApiResponse<unknown>): any => res.body as any;

/** Asserts status and (when given) the machine-readable error code of the consistent error envelope. */
export function expectError(res: ApiResponse<unknown>, status: number, code?: string): void {
  expect(res.status, `HTTP ${res.status} ${res.text.slice(0, 400)}`).toBe(status);
  if (code !== undefined) expect(bodyOf(res)?.error?.code, res.text.slice(0, 400)).toBe(code);
  if (status >= 400) expect(typeof bodyOf(res)?.error?.correlationId).toBe('string');
}

export function expectOk(res: ApiResponse<unknown>, status = 200): any {
  expect(res.status, `HTTP ${res.status} ${res.text.slice(0, 400)}`).toBe(status);
  return bodyOf(res);
}

// ---------------------------------------------------------------------------
// Database inspection (plan_migrator, scoped to one tenant)
// ---------------------------------------------------------------------------

export interface AuditFilter {
  operation?: string;
  resourceId?: string;
  outcome?: 'success' | 'denied';
}

export async function auditRows(world: World, orgId: string, filter: AuditFilter = {}) {
  return world.inOrg(orgId, (tx) =>
    tx.auditLog.findMany({
      where: {
        organizationId: orgId,
        ...(filter.operation ? { operation: filter.operation } : {}),
        ...(filter.resourceId ? { resourceId: filter.resourceId } : {}),
        ...(filter.outcome ? { outcome: filter.outcome } : {}),
      },
      orderBy: { createdAt: 'asc' },
    }),
  );
}

/** Every default-role member of an organization fixture. */
export const ROLE_KEYS = [
  'owner',
  'executive',
  'department_manager',
  'project_manager',
  'team_lead',
  'employee',
  'marketing_manager',
  'creator_designer',
  'publisher',
  'client',
] as const;
