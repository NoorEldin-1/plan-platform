import 'reflect-metadata';
import { withSystem } from '@plan/database';
import { expectUnauthorized, type ActingClient, type UserHandle } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit } from '../sprints/planning.test-support.js';
import type { ActiveSupportAccessDto, SupportGrantDto } from './support-access.service.js';

// Task 4.8a: support-access grants against the real module stack and PostgreSQL. Operators are users who are NOT
// members of the organization; they carry the `plan-platform-ops` realm role in their access token.

let h: OrgAccessHarness;
let operator: UserHandle;
let outsider: UserHandle;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  operator = await h.factories.user({ issuer: h.issuer.issuer, displayName: 'Platform Operator' });
  outsider = await h.factories.user({ issuer: h.issuer.issuer, displayName: 'Not an operator' });
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, audit } = k;
const A = (): string => h.fx.orgA.id;
const B = (): string => h.fx.orgB.id;
const OPS = { claims: { realm_access: { roles: ['plan-platform-ops'] } } };
const ops = (orgId: string | null = null): ActingClient => h.api.as(operator, orgId, OPS);

const body = (over: Record<string, unknown> = {}) => ({
  organizationId: A(),
  reason: 'Ticket 1234: project board does not load',
  scope: ['project.read', 'task.read'],
  hours: 4,
  ...over,
});

/** Rows written after the response (the per-request audit) need a moment. */
async function eventually<T>(read: () => Promise<T>, ok: (v: T) => boolean): Promise<T> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = await read();
    if (ok(value) || Date.now() > deadline) return value;
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function closeOpenGrants(): Promise<void> {
  for (const org of [A(), B()]) {
    await withSystem(
      (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE support_access_grants SET status = 'denied', decided_by_user_id = requested_by_user_id,
                  decided_at = now(), expires_at = NULL, scope = '{}' WHERE status = 'requested'`,
        ),
      { db: h.systemDb, context: { orgId: org } },
    );
    await withSystem(
      (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE support_access_grants SET status = 'revoked', ended_at = now() WHERE status = 'active'`,
        ),
      { db: h.systemDb, context: { orgId: org } },
    );
  }
}

async function requestGrant(over: Record<string, unknown> = {}): Promise<SupportGrantDto> {
  await closeOpenGrants();
  const res = await ops().post<SupportGrantDto>('support-access/requests', body(over));
  expect(res.status, res.text).toBe(201);
  return res.body;
}

describe('operator requests', () => {
  it('needs authentication', async () => {
    expectUnauthorized(await h.api.anonymous().post('support-access/requests', body()));
  });

  it('only a platform operator may ask (403 SUPPORT_OPERATOR_REQUIRED), members included', async () => {
    await expectErr(
      await h.api.as(outsider, null).post('support-access/requests', body()),
      403,
      'SUPPORT_OPERATOR_REQUIRED',
    );
    await expectErr(
      await h.api.as(h.fx.orgA.users.owner, null).post('support-access/requests', body()),
      403,
      'SUPPORT_OPERATOR_REQUIRED',
    );
    // The role must come from the realm roles claim, not a look-alike.
    await expectErr(
      await h.api
        .as(outsider, null, { claims: { roles: ['plan-platform-ops'] } })
        .post('support-access/requests', body()),
      403,
      'SUPPORT_OPERATOR_REQUIRED',
    );
  });

  it('validates the body (422) and enforces the configured maximum and the read-only scope', async () => {
    await closeOpenGrants();
    await expectErr(
      await ops().post('support-access/requests', body({ hours: 0 })),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await ops().post('support-access/requests', body({ reason: '' })),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await ops().post('support-access/requests', body({ organizationId: 'nope' })),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await ops().post('support-access/requests', body({ hours: 9 })),
      422,
      'SUPPORT_ACCESS_HOURS_EXCEEDED',
    );
    const scope = await expectErr(
      await ops().post('support-access/requests', body({ scope: ['project.read', 'task.update'] })),
      422,
      'SUPPORT_ACCESS_SCOPE_INVALID',
    );
    expect(scope.details).toEqual({ invalid: ['task.update'] });
    await expectErr(
      await ops().post(
        'support-access/requests',
        body({ organizationId: '00000000-0000-4000-8000-00000000abcd' }),
      ),
      404,
      'SUPPORT_ORGANIZATION_NOT_FOUND',
    );
  });

  it('records the request, audited in the organization; a second open request conflicts (409)', async () => {
    const grant = await requestGrant();
    expect(grant).toMatchObject({
      status: 'requested',
      requestedScope: ['project.read', 'task.read'],
      requestedHours: 4,
      scope: [],
      expiresAt: null,
    });
    await expectErr(
      await ops().post('support-access/requests', body()),
      409,
      'SUPPORT_ACCESS_ALREADY_OPEN',
    );
    const rows = await audit(A(), 'support_access.request');
    expect(rows.at(-1)).toMatchObject({
      actorUserId: operator.id,
      resourceId: grant.id,
      summary: expect.objectContaining({ grantId: grant.id }),
    });
  });

  it('a request alone grants nothing: the operator is still not a member', async () => {
    await requestGrant();
    await expectErr(await ops(A()).get('projects'), 403, 'NOT_A_MEMBER');
  });
});

describe('owner decisions', () => {
  it('list, approve, deny and revoke need support_access.manage', async () => {
    const grant = await requestGrant();
    for (const role of ['employee', 'project_manager', 'executive']) {
      const api = as(role);
      await expectErr(await api.get('support-access/grants'), 403, 'FORBIDDEN');
      await expectErr(
        await api.post(`support-access/grants/${grant.id}/approve`, {}),
        403,
        'FORBIDDEN',
      );
      await expectErr(
        await api.post(`support-access/grants/${grant.id}/deny`, {}),
        403,
        'FORBIDDEN',
      );
      await expectErr(
        await api.post(`support-access/grants/${grant.id}/revoke`, {}),
        403,
        'FORBIDDEN',
      );
    }
    expectUnauthorized(await h.api.anonymous(A()).get('support-access/grants'));
  });

  it('cross-tenant: another organization neither sees nor decides the grant (404)', async () => {
    const grant = await requestGrant();
    const other = h.api.as(h.fx.orgB.users.owner, B());
    const list = await other.get<{ grants: SupportGrantDto[] }>('support-access/grants');
    expect(list.status).toBe(200);
    expect(list.body.grants.map((g) => g.id)).not.toContain(grant.id);
    await expectErr(
      await other.post(`support-access/grants/${grant.id}/approve`, {}),
      404,
      'SUPPORT_ACCESS_NOT_FOUND',
    );
    await expectErr(
      await other.post(`support-access/grants/${grant.id}/deny`, {}),
      404,
      'SUPPORT_ACCESS_NOT_FOUND',
    );
    await expectErr(
      await other.post(`support-access/grants/${grant.id}/revoke`, {}),
      404,
      'SUPPORT_ACCESS_NOT_FOUND',
    );
  });

  it('approval validates the id, the time limit and the scope (an owner may narrow, never widen)', async () => {
    const grant = await requestGrant();
    const owner = as('owner');
    await expectErr(
      await owner.post('support-access/grants/not-a-uuid/approve', {}),
      400,
      'INVALID_ID',
    );
    await expectErr(
      await owner.post(`support-access/grants/${grant.id}/approve`, { hours: 99 }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await owner.post(`support-access/grants/${grant.id}/approve`, { hours: 9 }),
      422,
      'SUPPORT_ACCESS_HOURS_EXCEEDED',
    );
    await expectErr(
      await owner.post(`support-access/grants/${grant.id}/approve`, { scope: ['audit.read'] }),
      422,
      'SUPPORT_ACCESS_SCOPE_INVALID',
    );
    await expectErr(
      await owner.post('support-access/grants/00000000-0000-4000-8000-00000000abcd/approve', {}),
      404,
      'SUPPORT_ACCESS_NOT_FOUND',
    );
  });

  it('grants a time-limited, scoped, read-only access; every use is audited with the grant id', async () => {
    const grant = await requestGrant();
    const owner = as('owner');
    const before = Date.now();
    const res = await owner.post<SupportGrantDto>(`support-access/grants/${grant.id}/approve`, {
      hours: 2,
      scope: ['project.read'],
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ status: 'active', scope: ['project.read'] });
    const expires = Date.parse(res.body.expiresAt ?? '');
    expect(expires).toBeGreaterThanOrEqual(before + 2 * 3_600_000 - 1000);
    expect(expires).toBeLessThanOrEqual(Date.now() + 2 * 3_600_000 + 1000);
    expect((await audit(A(), 'support_access.grant')).at(-1)).toMatchObject({
      actorUserId: h.fx.orgA.users.owner.id,
      resourceId: grant.id,
    });
    await expectErr(
      await owner.post(`support-access/grants/${grant.id}/approve`, {}),
      409,
      'SUPPORT_ACCESS_NOT_PENDING',
    );
    await expectErr(
      await owner.post(`support-access/grants/${grant.id}/deny`, {}),
      409,
      'SUPPORT_ACCESS_NOT_PENDING',
    );

    // Every member sees the banner data.
    const banner = await as('employee').get<ActiveSupportAccessDto>('support-access/active');
    expect(banner.status).toBe(200);
    expect(banner.body.active).toEqual([
      { id: grant.id, expiresAt: res.body.expiresAt, scope: ['project.read'] },
    ]);
    expect(
      (
        await h.api
          .as(h.fx.orgB.users.employee, B())
          .get<ActiveSupportAccessDto>('support-access/active')
      ).body.active,
    ).toEqual([]);

    // The operator reads inside the scope...
    const read = await ops(A()).get('projects');
    expect(read.status, read.text).toBe(200);
    // ...not outside it (no task.read in the narrowed scope), and never writes.
    await expectErr(await ops(A()).get('audit-logs'), 403, 'FORBIDDEN');
    await expectErr(
      await ops(A()).post('projects', { title: 'x', code: 'SUP1' }),
      403,
      'SUPPORT_ACCESS_READ_ONLY',
    );
    // The grant is for organization A only.
    await expectErr(await ops(B()).get('projects'), 403, 'NOT_A_MEMBER');

    const uses = await eventually(
      () => audit(A(), 'support_access.use'),
      (rows) => rows.filter((r) => r.resourceId === grant.id).length >= 3,
    );
    const mine = uses.filter((r) => r.resourceId === grant.id);
    expect(
      mine.map((r) => [
        r.outcome,
        (r.summary as { method: string }).method,
        (r.summary as { status: number }).status,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['success', 'GET', 200],
        ['denied', 'GET', 403],
        ['denied', 'POST', 403],
      ]),
    );
    for (const r of mine) {
      expect(r.actorUserId).toBe(operator.id);
      expect(r.summary).toMatchObject({ grantId: grant.id });
    }
  });

  it('a grant never opens permission-free routes (chat browse, messages, search, people) outside its scope', async () => {
    const grant = await requestGrant({ scope: ['audit.read'] });
    const approved = await as('owner').post(`support-access/grants/${grant.id}/approve`, {});
    expect(approved.status, approved.text).toBe(200);
    const on = await as('owner').patch('settings/feature-flags', { flags: { chat: true } });
    expect(on.status, on.text).toBe(200);
    const channel = await as('owner').post<{ id: string }>('chat/channels', {
      name: 'support-scope',
    });
    expect(channel.status, channel.text).toBe(201);
    for (const path of [
      'chat/channels',
      'chat/channels/browse',
      `chat/channels/${channel.body.id}`,
      `chat/channels/${channel.body.id}/messages`,
      `chat/channels/${channel.body.id}/members`,
      'chat/people',
      'chat/presence',
      'chat/search?q=plan',
      'notifications',
      'me/mcp-activity',
      'mcp-tokens',
      `organizations/${A()}/invitations`,
      `organizations/${A()}/invitations/policy`,
      'portal/projects',
      'projects',
      'me/tasks',
    ]) {
      const res = await ops(A()).get(path);
      expect(res.status, `${path}: ${res.text.slice(0, 200)}`).toBe(403);
    }
    // Inside the scope, and the harmless context the operator's page needs.
    for (const path of [
      'audit-logs',
      'support-access/active',
      `organizations/${A()}`,
      'settings/feature-flags',
    ]) {
      const res = await ops(A()).get(path);
      expect(res.status, `${path}: ${res.text.slice(0, 200)}`).toBe(200);
    }
    const refused = await eventually(
      () => audit(A(), 'support_access.use'),
      (rows) =>
        rows.some(
          (r) =>
            r.resourceId === grant.id &&
            r.outcome === 'denied' &&
            (r.summary as { path: string }).path.endsWith('/chat/people'),
        ),
    );
    expect(refused.some((r) => r.resourceId === grant.id && r.outcome === 'denied')).toBe(true);
  });

  it('revocation ends access at once; revoking twice conflicts', async () => {
    const grant = await requestGrant();
    const owner = as('owner');
    expect((await owner.post(`support-access/grants/${grant.id}/approve`, {})).status).toBe(200);
    expect((await ops(A()).get('projects')).status).toBe(200);
    const revoked = await owner.post<SupportGrantDto>(
      `support-access/grants/${grant.id}/revoke`,
      {},
    );
    expect(revoked.status, revoked.text).toBe(200);
    expect(revoked.body.status).toBe('revoked');
    await expectErr(await ops(A()).get('projects'), 403, 'NOT_A_MEMBER');
    await expectErr(
      await owner.post(`support-access/grants/${grant.id}/revoke`, {}),
      409,
      'SUPPORT_ACCESS_NOT_ACTIVE',
    );
    expect((await audit(A(), 'support_access.revoke')).at(-1)?.resourceId).toBe(grant.id);
    expect(
      (await as('employee').get<ActiveSupportAccessDto>('support-access/active')).body.active,
    ).toEqual([]);
  });

  it('denial records the decision and grants nothing', async () => {
    const grant = await requestGrant();
    const denied = await as('owner').post<SupportGrantDto>(
      `support-access/grants/${grant.id}/deny`,
      {},
    );
    expect(denied.status, denied.text).toBe(200);
    expect(denied.body).toMatchObject({ status: 'denied', expiresAt: null });
    await expectErr(await ops(A()).get('projects'), 403, 'NOT_A_MEMBER');
    expect((await audit(A(), 'support_access.deny')).at(-1)?.resourceId).toBe(grant.id);
  });

  it('expires on time: refused the moment it lapses, then closed and audited by the expiry function', async () => {
    const grant = await requestGrant();
    expect((await as('owner').post(`support-access/grants/${grant.id}/approve`, {})).status).toBe(
      200,
    );
    await withSystem(
      (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE support_access_grants SET decided_at = now() - interval '2 hours',
                  expires_at = now() - interval '1 minute' WHERE id = '${grant.id}'`,
        ),
      { db: h.systemDb, context: { orgId: A() } },
    );
    await expectErr(await ops(A()).get('projects'), 403, 'NOT_A_MEMBER');
    expect(
      (await as('employee').get<ActiveSupportAccessDto>('support-access/active')).body.active,
    ).toEqual([]);

    const expire = async (): Promise<number> =>
      (
        await h.systemDb.$queryRawUnsafe<{ n: number }[]>(
          `SELECT plan_support_access_expire(now(), 100) AS n`,
        )
      )[0]?.n ?? -1;
    expect(await expire()).toBeGreaterThanOrEqual(1);
    const list = await as('owner').get<{ grants: SupportGrantDto[] }>('support-access/grants');
    expect(list.body.grants.find((g) => g.id === grant.id)?.status).toBe('expired');
    const rows = await audit(A(), 'support_access.expired');
    expect(rows.at(-1)).toMatchObject({ resourceId: grant.id, actorUserId: null });
    // Idempotent: nothing left to close.
    expect(await expire()).toBe(0);
  });

  it('the database refuses a grant longer than 72 hours whatever the application says', async () => {
    const grant = await requestGrant();
    await expect(
      withSystem(
        (tx) =>
          tx.$executeRawUnsafe(
            `UPDATE support_access_grants SET status = 'active', scope = '{project.read}',
                    decided_by_user_id = requested_by_user_id, decided_at = now(),
                    expires_at = now() + interval '73 hours' WHERE id = '${grant.id}'`,
          ),
        { db: h.systemDb, context: { orgId: A() } },
      ),
    ).rejects.toThrow(/support_access_grants_granted_shape/);
  });
});
