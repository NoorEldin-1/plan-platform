import 'reflect-metadata';
import { SEED, withSystem } from '@plan/database';
import {
  createTestIssuer,
  type MintClaims,
  type MintOptions,
  type TestIssuer,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestApp, type TestApp } from '../testing/app.js';

const infra = inject('infra');
const [orgA, orgB] = SEED.orgs;
const ownerA = SEED.users.find((u) => u.email === 'ownera@orga.test')!;
const memberA = SEED.users.find((u) => u.email === 'membera@orga.test')!;
const ownerB = SEED.users.find((u) => u.email === 'ownerb@orgb.test')!;

let idp: TestIssuer;
let api: TestApp;

/** Mints through the shared test issuer; `email` stays optional so the "no email claim" case can be expressed. */
const mint = (claims: Omit<MintClaims, 'email'> & { email?: string }, options?: MintOptions) =>
  idp.mint(claims as MintClaims, options);

const tokenFor = (u: { id: string; email: string }, extra: Record<string, unknown> = {}) =>
  mint({ sub: u.id, email: u.email, email_verified: true, name: 'Test', ...extra });

interface Body {
  [key: string]: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function json(res: Response): Promise<Body> {
  return (await res.json()) as Body;
}

function expectErrorShape(body: Body, code: string): void {
  expect(body.error).toMatchObject({ code });
  expect(typeof body.error.message).toBe('string');
  expect(typeof body.error.correlationId).toBe('string');
  expect(body.error.correlationId.length).toBeGreaterThan(8);
}

beforeAll(async () => {
  idp = await createTestIssuer({ port: infra.issuerPort });
  api = await createTestApp(infra, {
    issuer: idp.issuer,
    audience: idp.audience,
    clockToleranceSeconds: 5,
  });
});
afterAll(async () => {
  await api?.close();
  await idp?.close();
});

describe('public routes', () => {
  it('serves /health and /ready without credentials', async () => {
    expect((await api.request('/health')).status).toBe(200);
    expect((await api.request('/ready')).status).toBe(200);
  });

  it('serves the release tag at /api/v1/version without credentials', async () => {
    const res = await api.request('/api/v1/version');
    expect(res.status).toBe(200);
    expect(typeof ((await res.json()) as { version: string }).version).toBe('string');
  });
});

describe('authentication (401)', () => {
  it('rejects a request without a token with the consistent error body and a challenge header', async () => {
    const res = await api.request('/api/v1/me');
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    expectErrorShape(await json(res), 'UNAUTHENTICATED');
  });

  it('rejects org-scoped routes without a token', async () => {
    expect((await api.request('/api/v1/probe/read', { org: orgA!.id })).status).toBe(401);
  });

  it('echoes a well-formed correlation id and replaces a malicious one', async () => {
    const ok = await api.request('/api/v1/me', { headers: { 'x-correlation-id': 'abc-123' } });
    expect(ok.headers.get('x-correlation-id')).toBe('abc-123');
    expect((await json(ok)).error.correlationId).toBe('abc-123');
    const bad = await api.request('/api/v1/me', {
      headers: { 'x-correlation-id': 'evil <script>alert(1)</script>' },
    });
    expect(bad.headers.get('x-correlation-id')).not.toContain('<script>');
  });

  it.each([
    ['Basic auth scheme', 'Basic dXNlcjpwYXNz'],
    ['Bearer without token', 'Bearer'],
    ['Bearer with garbage', 'Bearer not-a-jwt'],
    ['two tokens', 'Bearer a.b.c d.e.f'],
  ])('rejects %s', async (_name, header) => {
    const res = await api.request('/api/v1/me', { headers: { authorization: header } });
    expect(res.status).toBe(401);
  });

  it('rejects an expired token', async () => {
    const res = await api.request('/api/v1/me', {
      token: await mint({ sub: ownerA.id, email: ownerA.email }, { expiresIn: -120 }),
    });
    expect(res.status).toBe(401);
  });

  it('rejects a token for another audience (e.g. the web client id token)', async () => {
    const res = await api.request('/api/v1/me', {
      token: await mint({ sub: ownerA.id, email: ownerA.email }, { audience: 'plan-web' }),
    });
    expect(res.status).toBe(401);
  });

  it('rejects a token from another issuer', async () => {
    const res = await api.request('/api/v1/me', {
      token: await mint(
        { sub: ownerA.id, email: ownerA.email },
        { issuer: 'http://evil.test/realms/plan' },
      ),
    });
    expect(res.status).toBe(401);
  });

  it('rejects a token signed with an unpublished key', async () => {
    const res = await api.request('/api/v1/me', {
      token: await mint({ sub: ownerA.id, email: ownerA.email }, { signWithOtherKey: true }),
    });
    expect(res.status).toBe(401);
  });

  it('rejects alg none', async () => {
    const res = await api.request('/api/v1/me', {
      token: await idp.mintAlgNone({ sub: ownerA.id, email: ownerA.email }),
    });
    expect(res.status).toBe(401);
  });

  it('does not reveal why a token was rejected', async () => {
    const res = await api.request('/api/v1/me', {
      token: await mint({ sub: ownerA.id, email: ownerA.email }, { expiresIn: -120 }),
    });
    const body = await json(res);
    expect(JSON.stringify(body)).not.toMatch(/expired|signature|audience|issuer/i);
  });

  it('answers 503 (not 401) when the identity provider cannot be reached', async () => {
    const deadIdp = await createTestIssuer();
    const token = await deadIdp.mint({ sub: ownerA.id, email: ownerA.email });
    const issuer = deadIdp.issuer;
    await deadIdp.close();
    const isolated = await createTestApp(infra, {
      issuer,
      audience: 'plan-api',
      clockToleranceSeconds: 5,
    });
    try {
      const res = await isolated.request('/api/v1/me', { token });
      expect(res.status).toBe(503);
      expectErrorShape(await json(res), 'IDENTITY_PROVIDER_UNAVAILABLE');
    } finally {
      await isolated.close();
    }
  });
});

describe('organization selection and membership (400/403)', () => {
  it('lets an active member in (200) and exposes the validated organization', async () => {
    const res = await api.request('/api/v1/probe/read', {
      token: await tokenFor(memberA),
      org: orgA!.id,
    });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({
      ok: true,
      organizationId: orgA!.id,
      userId: memberA.id,
    });
  });

  it('requires X-Org-Id on org-scoped routes (400)', async () => {
    const res = await api.request('/api/v1/probe/read', { token: await tokenFor(memberA) });
    expect(res.status).toBe(400);
    expectErrorShape(await json(res), 'ORGANIZATION_REQUIRED');
  });

  it.each(['not-a-uuid', "'; DROP TABLE memberships;--", '1', ' '])(
    'rejects malformed X-Org-Id %j (400)',
    async (value) => {
      const res = await api.request('/api/v1/probe/read', {
        token: await tokenFor(memberA),
        headers: { 'x-org-id': value },
      });
      expect(res.status).toBe(400);
    },
  );

  it('rejects a duplicated X-Org-Id header (400)', async () => {
    const h = new Headers();
    h.append('x-org-id', orgA!.id);
    h.append('x-org-id', orgB!.id);
    const res = await api.request('/api/v1/probe/read', {
      token: await tokenFor(ownerA),
      headers: h,
    });
    expect([400]).toContain(res.status);
  });

  it('cross-org header spoof: a member of Org A naming Org B gets 403', async () => {
    const res = await api.request('/api/v1/probe/read', {
      token: await tokenFor(ownerA),
      org: orgB!.id,
    });
    expect(res.status).toBe(403);
    expectErrorShape(await json(res), 'NOT_A_MEMBER');
  });

  it('answers identically for an organization that does not exist (no existence oracle)', async () => {
    const spoof = await api.request('/api/v1/probe/read', {
      token: await tokenFor(ownerA),
      org: orgB!.id,
    });
    const ghost = await api.request('/api/v1/probe/read', {
      token: await tokenFor(ownerA),
      org: '99999999-9999-4999-8999-999999999999',
    });
    expect(ghost.status).toBe(spoof.status);
    const a = await json(spoof);
    const b = await json(ghost);
    expect(b.error.code).toBe(a.error.code);
    expect(b.error.message).toBe(a.error.message);
  });

  it('a user of Org B cannot use Org A either', async () => {
    const res = await api.request('/api/v1/probe/read', {
      token: await tokenFor(ownerB),
      org: orgA!.id,
    });
    expect(res.status).toBe(403);
  });

  it('is deny-by-default: an org route without a permission declaration is 403 even for the owner', async () => {
    const res = await api.request('/api/v1/probe/undeclared', {
      token: await tokenFor(ownerA),
      org: orgA!.id,
    });
    expect(res.status).toBe(403);
    expectErrorShape(await json(res), 'FORBIDDEN');
  });

  it('feeds the permissions engine: owner may manage roles, employee may not', async () => {
    expect(
      (await api.request('/api/v1/probe/admin', { token: await tokenFor(ownerA), org: orgA!.id }))
        .status,
    ).toBe(200);
    const denied = await api.request('/api/v1/probe/admin', {
      token: await tokenFor(memberA),
      org: orgA!.id,
    });
    expect(denied.status).toBe(403);
    expectErrorShape(await json(denied), 'FORBIDDEN');
  });
});

describe('membership state is re-read on every request (revocation)', () => {
  const setMembershipStatus = (orgId: string, userId: string, status: 'active' | 'suspended') =>
    withSystem(
      (tx) =>
        tx.membership.update({
          where: { organizationId_userId: { organizationId: orgId, userId } },
          data: { status },
        }),
      { db: api.systemDb, context: { orgId } },
    );

  it('suspension takes effect on the very next request, with the same token', async () => {
    const token = await tokenFor(memberA);
    expect((await api.request('/api/v1/probe/read', { token, org: orgA!.id })).status).toBe(200);
    await setMembershipStatus(orgA!.id, memberA.id, 'suspended');
    try {
      const res = await api.request('/api/v1/probe/read', { token, org: orgA!.id });
      expect(res.status).toBe(403);
      expectErrorShape(await json(res), 'MEMBERSHIP_SUSPENDED');
    } finally {
      await setMembershipStatus(orgA!.id, memberA.id, 'active');
    }
    expect((await api.request('/api/v1/probe/read', { token, org: orgA!.id })).status).toBe(200);
  });

  it('removal of the membership takes effect on the next request', async () => {
    const token = await tokenFor(memberA);
    const original = await withSystem(
      (tx) =>
        tx.membership.findUniqueOrThrow({
          where: { organizationId_userId: { organizationId: orgA!.id, userId: memberA.id } },
        }),
      {
        db: api.systemDb,
        context: { orgId: orgA!.id },
      },
    );
    // grants reference the membership: detach by revoking, then delete
    await withSystem(
      async (tx) => {
        await tx.membershipRoleGrant.deleteMany({ where: { membershipId: original.id } });
        await tx.membership.delete({ where: { id: original.id } });
      },
      { db: api.systemDb, context: { orgId: orgA!.id } },
    );
    try {
      const res = await api.request('/api/v1/probe/read', { token, org: orgA!.id });
      expect(res.status).toBe(403);
      expectErrorShape(await json(res), 'NOT_A_MEMBER');
    } finally {
      await withSystem(
        async (tx) => {
          await tx.membership.create({
            data: {
              id: original.id,
              organizationId: orgA!.id,
              userId: memberA.id,
              departmentId: original.departmentId,
              reportsToMembershipId: original.reportsToMembershipId,
            },
          });
          await tx.membershipRoleGrant.create({
            data: {
              organizationId: orgA!.id,
              membershipId: original.id,
              roleId: (await tx.role.findFirstOrThrow({ where: { key: 'employee' } })).id,
              scopeType: 'organization',
            },
          });
        },
        { db: api.systemDb, context: { orgId: orgA!.id } },
      );
    }
    expect((await api.request('/api/v1/probe/read', { token, org: orgA!.id })).status).toBe(200);
  });

  it('a suspended organization is unavailable to its members', async () => {
    const token = await tokenFor(ownerB);
    const setOrg = (status: 'active' | 'suspended') =>
      withSystem((tx) => tx.organization.update({ where: { id: orgB!.id }, data: { status } }), {
        db: api.systemDb,
        context: { orgId: orgB!.id },
      });
    await setOrg('suspended');
    try {
      const res = await api.request('/api/v1/probe/read', { token, org: orgB!.id });
      expect(res.status).toBe(403);
      expectErrorShape(await json(res), 'ORGANIZATION_UNAVAILABLE');
    } finally {
      await setOrg('active');
    }
  });

  it('a revoked role grant leaves the member without permissions', async () => {
    const token = await tokenFor(memberA);
    await withSystem(
      (tx) =>
        tx.membershipRoleGrant.updateMany({
          where: { membership: { userId: memberA.id } },
          data: { revokedAt: new Date() },
        }),
      {
        db: api.systemDb,
        context: { orgId: orgA!.id },
      },
    );
    try {
      expect((await api.request('/api/v1/probe/read', { token, org: orgA!.id })).status).toBe(403);
    } finally {
      await withSystem(
        (tx) =>
          tx.membershipRoleGrant.updateMany({
            where: { membership: { userId: memberA.id } },
            data: { revokedAt: null },
          }),
        {
          db: api.systemDb,
          context: { orgId: orgA!.id },
        },
      );
    }
    expect((await api.request('/api/v1/probe/read', { token, org: orgA!.id })).status).toBe(200);
  });
});

describe('GET /api/v1/me and /me/organizations', () => {
  it('returns identity and the membership list (identity-only: no X-Org-Id needed)', async () => {
    const res = await api.request('/api/v1/me', { token: await tokenFor(ownerA) });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.user).toMatchObject({ id: ownerA.id, email: ownerA.email });
    expect(body.identity).toEqual({ issuer: idp.issuer, subject: ownerA.id });
    expect(body.memberships).toHaveLength(1);
    expect(body.memberships[0]).toMatchObject({
      organizationId: orgA!.id,
      organizationName: 'Org A',
      status: 'active',
      organizationStatus: 'active',
      roles: [{ key: 'owner', name: 'Owner' }],
      memberCount: SEED.users.filter((u) => u.org === 'a').length,
    });
    expect(body.activeOrganization).toBeNull();
    expect(body.activeOrganizationError).toBeNull();
  });

  it('never lists organizations of other users', async () => {
    const body = await json(await api.request('/api/v1/me', { token: await tokenFor(ownerB) }));
    expect(body.memberships.map((m: { organizationId: string }) => m.organizationId)).toEqual([
      orgB!.id,
    ]);
  });

  it('reports the active organization with engine-derived permissions when X-Org-Id is valid', async () => {
    const body = await json(
      await api.request('/api/v1/me', { token: await tokenFor(memberA), org: orgA!.id }),
    );
    expect(body.activeOrganization).toMatchObject({
      organizationId: orgA!.id,
      membershipType: 'internal',
      roles: [{ key: 'employee' }],
    });
    expect(body.activeOrganization.permissions).toContain('project.read');
    expect(body.activeOrganization.permissions).not.toContain('role.manage');
  });

  it('reports a spoofed organization as an error field, not as access', async () => {
    const res = await api.request('/api/v1/me', { token: await tokenFor(ownerA), org: orgB!.id });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.activeOrganization).toBeNull();
    expect(body.activeOrganizationError).toBe('NOT_A_MEMBER');
  });

  it('reports a suspended membership with its status and the matching error', async () => {
    await withSystem(
      (tx) =>
        tx.membership.updateMany({ where: { userId: memberA.id }, data: { status: 'suspended' } }),
      {
        db: api.systemDb,
        context: { orgId: orgA!.id },
      },
    );
    try {
      const body = await json(
        await api.request('/api/v1/me', { token: await tokenFor(memberA), org: orgA!.id }),
      );
      expect(body.activeOrganization).toBeNull();
      expect(body.activeOrganizationError).toBe('MEMBERSHIP_SUSPENDED');
      expect(body.memberships[0]).toMatchObject({ organizationId: orgA!.id, status: 'suspended' });
    } finally {
      await withSystem(
        (tx) =>
          tx.membership.updateMany({ where: { userId: memberA.id }, data: { status: 'active' } }),
        {
          db: api.systemDb,
          context: { orgId: orgA!.id },
        },
      );
    }
  });

  it('GET /me/organizations returns the switcher list', async () => {
    const res = await api.request('/api/v1/me/organizations', { token: await tokenFor(ownerA) });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.organizations).toHaveLength(1);
    expect(body.organizations[0]).toMatchObject({
      organizationId: orgA!.id,
      membershipId: expect.any(String),
    });
  });

  it('requires authentication', async () => {
    expect((await api.request('/api/v1/me/organizations')).status).toBe(401);
  });
});

describe('first login and identity linking', () => {
  it('creates a user on first login with no memberships and no access to any organization', async () => {
    const sub = 'kc-new-user-1';
    const token = await mint({
      sub,
      email: 'Newcomer@Example.test',
      email_verified: true,
      name: 'New Comer',
    });
    const me = await json(await api.request('/api/v1/me', { token }));
    expect(me.user).toMatchObject({ email: 'newcomer@example.test', displayName: 'New Comer' });
    expect(me.memberships).toEqual([]);
    const res = await api.request('/api/v1/probe/read', { token, org: orgA!.id });
    expect(res.status).toBe(403);
    // second call is the same user
    const again = await json(await api.request('/api/v1/me', { token }));
    expect(again.user.id).toBe(me.user.id);
  });

  it('handles parallel first requests for the same subject without duplicates or errors', async () => {
    const token = await mint({
      sub: 'kc-parallel',
      email: 'parallel@example.test',
      email_verified: true,
    });
    const results = await Promise.all(
      Array.from({ length: 8 }, () => api.request('/api/v1/me', { token })),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    const ids = new Set((await Promise.all(results.map(json))).map((b) => b.user.id));
    expect(ids.size).toBe(1);
    const rows = await api.db.user.count({ where: { oidcSubject: 'kc-parallel' } });
    expect(rows).toBe(1);
  });

  it('refuses to create a user from a token without an email claim', async () => {
    const token = await mint({ sub: 'kc-no-email' });
    const res = await api.request('/api/v1/me', { token });
    expect(res.status).toBe(403);
    expectErrorShape(await json(res), 'IDENTITY_INCOMPLETE');
  });

  it('links a provisional seeded user by VERIFIED e-mail, once', async () => {
    // Seeded rows are provisional: oidc_subject = id. A realm that issues other subjects must still resolve to the same user.
    const first = await mint({
      sub: 'kc-realm-subject-memberB',
      email: 'ownerb@orgb.test',
      email_verified: true,
    });
    // use a fresh seeded-like provisional user so other tests stay stable
    const provisionalId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    await api.systemDb.user.create({
      data: {
        id: provisionalId,
        oidcIssuer: idp.issuer,
        oidcSubject: provisionalId,
        email: 'provisional@orga.test',
        displayName: 'Provisional',
      },
    });
    const linkToken = await mint({
      sub: 'kc-realm-subject-prov',
      email: 'provisional@orga.test',
      email_verified: true,
    });
    const me = await json(await api.request('/api/v1/me', { token: linkToken }));
    expect(me.user.id).toBe(provisionalId);
    const row = await api.systemDb.user.findUniqueOrThrow({ where: { id: provisionalId } });
    expect(row.oidcSubject).toBe('kc-realm-subject-prov');

    // A second IdP account with the same e-mail cannot take the row over.
    const intruder = await mint({
      sub: 'kc-intruder',
      email: 'provisional@orga.test',
      email_verified: true,
    });
    const meIntruder = await json(await api.request('/api/v1/me', { token: intruder }));
    expect(meIntruder.user.id).not.toBe(provisionalId);
    expect(meIntruder.memberships).toEqual([]);
    expect(
      (await api.systemDb.user.findUniqueOrThrow({ where: { id: provisionalId } })).oidcSubject,
    ).toBe('kc-realm-subject-prov');
    void first;
  });

  it('does NOT link by an unverified e-mail', async () => {
    const id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    await api.systemDb.user.create({
      data: {
        id,
        oidcIssuer: idp.issuer,
        oidcSubject: id,
        email: 'unverified@orga.test',
        displayName: 'Unverified',
      },
    });
    const token = await mint({
      sub: 'kc-unverified',
      email: 'unverified@orga.test',
      email_verified: false,
    });
    const me = await json(await api.request('/api/v1/me', { token }));
    expect(me.user.id).not.toBe(id);
    expect((await api.systemDb.user.findUniqueOrThrow({ where: { id } })).oidcSubject).toBe(id);
  });

  it('does NOT link to a row of another issuer', async () => {
    const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    await api.systemDb.user.create({
      data: {
        id,
        oidcIssuer: 'http://other-idp.test',
        oidcSubject: id,
        email: 'foreign@orga.test',
        displayName: 'Foreign',
      },
    });
    const token = await mint({
      sub: 'kc-foreign',
      email: 'foreign@orga.test',
      email_verified: true,
    });
    const me = await json(await api.request('/api/v1/me', { token }));
    expect(me.user.id).not.toBe(id);
  });

  it('does NOT link when the e-mail matches several rows (ambiguous)', async () => {
    const ids = ['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2'];
    for (const id of ids) {
      await api.systemDb.user.create({
        data: {
          id,
          oidcIssuer: idp.issuer,
          oidcSubject: id,
          email: 'twin@orga.test',
          displayName: 'Twin',
        },
      });
    }
    const token = await mint({ sub: 'kc-twin', email: 'twin@orga.test', email_verified: true });
    const me = await json(await api.request('/api/v1/me', { token }));
    expect(ids).not.toContain(me.user.id);
  });

  it('seed users resolve directly when the realm uses the fixed ids as subjects', async () => {
    const me = await json(await api.request('/api/v1/me', { token: await tokenFor(ownerA) }));
    expect(me.user.id).toBe(ownerA.id);
  });
});
