import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { setTenantContext, withSystem } from '@plan/database';
import { createInMemoryLedger, sendInvitationEmail } from '@plan/notifications';
import { createMemoryTransport } from '@plan/notifications/testing';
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
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestApp, type TestApp } from '../../testing/app.js';
import { hashInviteToken } from './invitation-token.js';
import { loadInvitationsConfig } from './invitations.config.js';

const infra = inject('infra');

let issuer: TestIssuer;
let api: TestApp;
let client: ApiClient;
let factories: Factories;
let fx: TwoOrgsFixture;

const VERIFIED = { claims: { email_verified: true } };

interface Body {
  [key: string]: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const orgId = (o: 'A' | 'B'): string => (o === 'A' ? fx.orgA.id : fx.orgB.id);
const asOwnerA = (): ActingClient => client.as(fx.orgA.users.owner, fx.orgA.id, VERIFIED);
/** Employees, managers, ... are granted at department scope; only Owner/Executive exist at organization scope. */
const deptScope = (o: 'A' | 'B' = 'A') => ({
  type: 'department' as const,
  id: (o === 'A' ? fx.orgA : fx.orgB).department.id,
});
const tokenOf = (link: string): string => link.slice(link.lastIndexOf('/') + 1);
const invitationsUrl = (o: 'A' | 'B' = 'A'): string =>
  `/api/v1/organizations/${orgId(o)}/invitations`;

let counter = 0;
const freshEmail = (prefix = 'invitee'): string =>
  `${prefix}-${Date.now().toString(36)}-${(counter += 1)}@example.test`;

/** A person who signed in before (has a users row) but belongs to no organization. */
async function newcomer(email = freshEmail()): Promise<UserHandle> {
  return factories.user({ issuer: issuer.issuer, email });
}

async function createInvite(
  email: string,
  roleKey = 'employee',
  org: 'A' | 'B' = 'A',
): Promise<{ id: string; token: string; link: string }> {
  const owner = org === 'A' ? fx.orgA : fx.orgB;
  const res = await client
    .as(owner.users.owner, owner.id, VERIFIED)
    .post<Body>(invitationsUrl(org), {
      email,
      roleId: owner.roles[roleKey as 'employee'].id,
      ...(roleKey === 'executive' ? {} : { scope: deptScope(org) }),
    });
  expect(res.status, res.text).toBe(201);
  return { id: res.body.id, link: res.body.inviteLink, token: tokenOf(res.body.inviteLink) };
}

const acceptAs = (
  user: UserHandle,
  token: string,
  opts: { org?: string | null; verified?: boolean } = {},
) =>
  client
    .as(user, opts.org ?? null, opts.verified === false ? {} : VERIFIED)
    .post<Body>(`/api/v1/invites/${token}/accept`);

const sys = <T>(org: string, fn: Parameters<typeof withSystem<T>>[0]): Promise<T> =>
  withSystem(fn, { db: api.systemDb, context: { orgId: org } });

const membershipCount = (org: string, userId: string): Promise<number> =>
  sys(org, (tx) => tx.membership.count({ where: { organizationId: org, userId } }));

async function expireInvitation(org: string, id: string): Promise<void> {
  await sys(org, (tx) =>
    tx.invitation.update({
      where: { id },
      data: {
        createdAt: new Date(Date.now() - 10 * 86400_000),
        expiresAt: new Date(Date.now() - 3 * 86400_000),
      },
    }),
  );
}

beforeAll(async () => {
  process.env.APP_URL = 'http://localhost:3000';
  process.env.INVITE_RATE_LIMIT_PER_MINUTE = '100000';
  issuer = await createTestIssuer();
  api = await createTestApp(infra, {
    issuer: issuer.issuer,
    audience: issuer.audience,
    clockToleranceSeconds: 5,
  });
  client = createApiClient(api.baseUrl, { issuer });
  factories = createFactories(api.systemDb);
  fx = await seedTwoOrgs(factories, { issuer: issuer.issuer });
});

afterAll(async () => {
  await api?.close();
  await issuer?.close();
});

describe('POST /organizations/:id/invitations', () => {
  it('creates an invitation: only the hash is stored, audit + outbox are written, the e-mail link matches', async () => {
    const email = freshEmail();
    const res = await asOwnerA().post<Body>(invitationsUrl(), {
      email,
      roleId: fx.orgA.roles.employee.id,
      scope: deptScope(),
    });
    expect(res.status, res.text).toBe(201);
    expect(res.body).toMatchObject({
      email,
      status: 'pending',
      role: { key: 'employee' },
      scope: { type: 'department', id: fx.orgA.department.id, name: fx.orgA.department.name },
      invitedBy: { name: fx.orgA.users.owner.displayName },
    });
    const token = tokenOf(res.body.inviteLink);
    expect(res.body.inviteLink).toBe(`http://localhost:3000/invites/${token}`);
    expect(token.length).toBeGreaterThanOrEqual(43); // 32 random bytes, base64url
    const ttlMs = new Date(res.body.expiresAt).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(6.9 * 86400_000);
    expect(ttlMs).toBeLessThanOrEqual(7 * 86400_000 + 5000);

    const row = await sys(orgId('A'), (tx) =>
      tx.invitation.findUniqueOrThrow({ where: { id: res.body.id } }),
    );
    expect(row.tokenHash).toBe(hashInviteToken(token));
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row.email).toBe(email);
    expect(row.invitedByMembershipId).toBe(fx.orgA.memberships.owner.id);

    const audit = await sys(orgId('A'), (tx) =>
      tx.auditLog.findMany({ where: { organizationId: orgId('A'), resourceId: row.id } }),
    );
    expect(audit.find((a) => a.operation === 'member.invite')).toMatchObject({
      actorUserId: fx.orgA.users.owner.id,
      outcome: 'success',
    });
    expect(JSON.stringify(audit)).not.toContain(token);

    const events = await sys(orgId('A'), (tx) =>
      tx.outboxEvent.findMany({ where: { organizationId: orgId('A'), resourceId: row.id } }),
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.eventType).toBe('invitation.created');
    expect(JSON.stringify(events[0]!.payload)).not.toContain(token); // sealed, never raw

    // The worker side: the outbox event renders the very same link the inviter was given.
    const transport = createMemoryTransport({});
    const delivered = await sendInvitationEmail(
      {
        id: events[0]!.id,
        organizationId: orgId('A'),
        eventType: events[0]!.eventType,
        payload: events[0]!.payload,
      },
      { transport, ledger: createInMemoryLedger(), config: loadInvitationsConfig() },
    );
    expect(delivered.status).toBe('sent');
    expect(transport.sent[0]!.to).toBe(email);
    expect(transport.sent[0]!.text).toContain(res.body.inviteLink);
  });

  it('normalizes the e-mail address to lower case', async () => {
    const res = await asOwnerA().post<Body>(invitationsUrl(), {
      email: `  MiXed-${Date.now()}@Example.TEST `,
      roleId: fx.orgA.roles.employee.id,
      scope: deptScope(),
    });
    expect(res.status, res.text).toBe(201);
    expect(res.body.email).toMatch(/^mixed-\d+@example\.test$/);
  });

  it('honours locale and a custom lifetime', async () => {
    const res = await asOwnerA().post<Body>(invitationsUrl(), {
      email: freshEmail(),
      roleId: fx.orgA.roles.employee.id,
      scope: deptScope(),
      locale: 'ar',
      expiresInDays: 3,
    });
    expect(res.status, res.text).toBe(201);
    const ttlMs = new Date(res.body.expiresAt).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(2.9 * 86400_000);
    expect(ttlMs).toBeLessThanOrEqual(3 * 86400_000 + 5000);
    const events = await sys(orgId('A'), (tx) =>
      tx.outboxEvent.findMany({ where: { resourceId: res.body.id } }),
    );
    expect((events[0]!.payload as Body).locale).toBe('ar');
  });

  it('rejects invalid input with 422 and a field list', async () => {
    const post = (body: unknown) => asOwnerA().post<Body>(invitationsUrl(), body);
    for (const bad of [
      {},
      { email: 'not-an-email', roleId: fx.orgA.roles.employee.id, scope: deptScope() },
      { email: freshEmail(), roleId: 'nope' },
      {
        email: freshEmail(),
        roleId: fx.orgA.roles.employee.id,
        scope: deptScope(),
        expiresInDays: 0,
      },
      {
        email: freshEmail(),
        roleId: fx.orgA.roles.employee.id,
        scope: deptScope(),
        expiresInDays: 31,
      },
      { email: freshEmail(), roleId: fx.orgA.roles.employee.id, locale: 'fr' },
      { email: freshEmail(), roleId: fx.orgA.roles.employee.id, organizationId: orgId('B') }, // unknown fields refused
    ]) {
      const res = await post(bad);
      expect(res.status, JSON.stringify(bad)).toBe(422);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    }
  });

  it('requires authentication (401) and the member.invite permission (403)', async () => {
    const body = { email: freshEmail(), roleId: fx.orgA.roles.employee.id, scope: deptScope() };
    expect((await client.anonymous(orgId('A')).post(invitationsUrl(), body)).status).toBe(401);
    for (const key of ['employee', 'client', 'executive'] as const) {
      const res = await client
        .as(fx.orgA.users[key], orgId('A'), VERIFIED)
        .post<Body>(invitationsUrl(), body);
      expect(res.status, key).toBe(403);
    }
  });

  it('authorizes before it validates: strangers never get a validation answer (403 / 404, not 422)', async () => {
    const junk = { email: 'not-an-address' };
    const employee = await client
      .as(fx.orgA.users.employee, orgId('A'), VERIFIED)
      .post<Body>(invitationsUrl(), junk);
    expect(employee.status).toBe(403);
    expect((await asOwnerA().post<Body>(invitationsUrl('B'), junk)).status).toBe(404);
    const list = await client
      .as(fx.orgA.users.employee, orgId('A'), VERIFIED)
      .get<Body>(`${invitationsUrl()}?status=bogus`);
    expect(list.status).toBe(403);
    // The inviter still gets the field list.
    expect((await asOwnerA().post<Body>(invitationsUrl(), junk)).status).toBe(422);
  });

  it('cannot create in another organization (header or path)', async () => {
    const body = { email: freshEmail(), roleId: fx.orgA.roles.employee.id, scope: deptScope() };
    // Owner A is not a member of B.
    const viaHeader = await client
      .as(fx.orgA.users.owner, orgId('B'), VERIFIED)
      .post<Body>(invitationsUrl('B'), body);
    expect(viaHeader.status).toBe(403);
    // Member of A, but the path names B: refused as not found.
    const viaPath = await asOwnerA().post<Body>(invitationsUrl('B'), body);
    expect(viaPath.status).toBe(404);
    expect(
      await sys(orgId('B'), (tx) => tx.invitation.count({ where: { email: body.email } })),
    ).toBe(0);
  });

  it('rejects a role from another organization (404) and malformed ids (400)', async () => {
    const res = await asOwnerA().post<Body>(invitationsUrl(), {
      email: freshEmail(),
      roleId: fx.orgB.roles.employee.id,
    });
    expect(res.status).toBe(404);
    const bad = await asOwnerA().post<Body>(`/api/v1/organizations/not-a-uuid/invitations`, {
      email: freshEmail(),
      roleId: fx.orgA.roles.employee.id,
      scope: deptScope(),
    });
    expect(bad.status).toBe(400);
  });

  it('never invites into the owner role', async () => {
    const res = await asOwnerA().post<Body>(invitationsUrl(), {
      email: freshEmail(),
      roleId: fx.orgA.roles.owner.id,
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('ROLE_NOT_INVITABLE');
  });

  it('cannot invite with a role above the inviter (delegation), and audits the denial', async () => {
    const stamp = Date.now();
    const inviterRole = await factories.role(orgId('A'), {
      key: `inviter-${stamp}`,
      permissions: ['member.invite', 'role.grant'],
    });
    const lowRole = await factories.role(orgId('A'), {
      key: `low-${stamp}`,
      permissions: ['member.invite'],
    });
    const inviter = await factories.user({ issuer: issuer.issuer });
    const membership = await factories.membership(orgId('A'), inviter.id);
    await factories.grantRole(orgId('A'), membership.id, inviterRole.id, { type: 'organization' });
    const as = client.as(inviter, orgId('A'), VERIFIED);

    const denied = await as.post<Body>(invitationsUrl(), {
      email: freshEmail(),
      roleId: fx.orgA.roles.employee.id,
      scope: deptScope(),
    });
    expect(denied.status, denied.text).toBe(403);
    expect(denied.body.error.code).toBe('DELEGATION_DENIED');
    expect(
      (
        await as.post<Body>(invitationsUrl(), {
          email: freshEmail(),
          roleId: fx.orgA.roles.executive.id,
        })
      ).status,
    ).toBe(403);

    // Even a role within the inviter's own permissions: staff roles are for organization owners to give.
    const low = await as.post<Body>(invitationsUrl(), { email: freshEmail(), roleId: lowRole.id });
    expect(low.status, low.text).toBe(403);
    expect(low.body.error.details).toMatchObject({ reason: 'owner_required' });

    const audits = await sys(orgId('A'), (tx) =>
      tx.auditLog.findMany({
        where: { organizationId: orgId('A'), actorUserId: inviter.id, outcome: 'denied' },
      }),
    );
    expect(audits.length).toBeGreaterThanOrEqual(3);
  });

  it('refuses duplicates: a pending invitation and an existing member', async () => {
    const email = freshEmail();
    await createInvite(email);
    const dup = await asOwnerA().post<Body>(invitationsUrl(), {
      email,
      roleId: fx.orgA.roles.employee.id,
      scope: deptScope(),
    });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('INVITATION_PENDING_EXISTS');

    const member = await asOwnerA().post<Body>(invitationsUrl(), {
      email: fx.orgA.users.employee.email.toUpperCase(),
      roleId: fx.orgA.roles.employee.id,
      scope: deptScope(),
    });
    expect(member.status).toBe(409);
    expect(member.body.error.code).toBe('ALREADY_MEMBER');
  });

  it('allows a new invitation once the previous one is revoked or expired, and the same address in another organization', async () => {
    const email = freshEmail();
    const first = await createInvite(email);
    await asOwnerA().post(`${invitationsUrl()}/${first.id}/revoke`);
    await createInvite(email);
    expect((await createInvite(email, 'employee', 'B')).id).toBeTruthy();

    const e2 = freshEmail();
    const second = await createInvite(e2);
    await expireInvitation(orgId('A'), second.id);
    await createInvite(e2);
  });

  it('two parallel creates for the same address leave exactly one pending invitation', async () => {
    const email = freshEmail();
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        asOwnerA().post<Body>(invitationsUrl(), {
          email,
          roleId: fx.orgA.roles.employee.id,
          scope: deptScope(),
        }),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(5);
  });
});

describe('scopes', () => {
  const url = () => invitationsUrl();

  it('an organization-wide grant is only possible for roles that may exist there (Owner and Executive)', async () => {
    const employee = await asOwnerA().post<Body>(url(), {
      email: freshEmail(),
      roleId: fx.orgA.roles.employee.id,
    });
    expect(employee.status).toBe(403);
    expect(employee.body.error).toMatchObject({
      code: 'DELEGATION_DENIED',
      details: { reason: 'role_scope_not_allowed' },
    });
    const executive = await asOwnerA().post<Body>(url(), {
      email: freshEmail(),
      roleId: fx.orgA.roles.executive.id,
    });
    expect(executive.status, executive.text).toBe(201);
    expect(executive.body.scope).toEqual({ type: 'organization', id: null, name: null });
  });

  it('supports workspace scope and validates the scope target', async () => {
    const ok = await asOwnerA().post<Body>(url(), {
      email: freshEmail(),
      roleId: fx.orgA.roles.creator_designer.id,
      scope: { type: 'workspace', id: fx.orgA.workspace.id },
    });
    expect(ok.status, ok.text).toBe(201);
    expect(ok.body.scope).toMatchObject({ type: 'workspace', name: fx.orgA.workspace.name });

    const post = (scope: unknown) =>
      asOwnerA().post<Body>(url(), {
        email: freshEmail(),
        roleId: fx.orgA.roles.employee.id,
        scope,
      });
    expect((await post({ type: 'department', id: fx.orgB.department.id })).status).toBe(404); // another organization's department
    expect(
      (await post({ type: 'department', id: '00000000-0000-4000-8000-000000000000' })).status,
    ).toBe(404);
    expect((await post({ type: 'department' })).status).toBe(422);
    expect((await post({ type: 'organization', id: fx.orgA.id })).status).toBe(422);
    expect(
      (await post({ type: 'project', id: '00000000-0000-4000-8000-000000000000' })).status,
    ).toBe(422);
  });

  it('a department-scoped manager can invite only into their own department, within their own authority', async () => {
    const otherDept = await factories.department(orgId('A'), { name: `Other ${Date.now()}` });
    const manager = await factories.user({ issuer: issuer.issuer });
    const membership = await factories.membership(orgId('A'), manager.id);
    await factories.grantRole(orgId('A'), membership.id, 'department_manager', {
      type: 'department',
      id: fx.orgA.department.id,
    });
    const as = client.as(manager, orgId('A'), VERIFIED);
    const body = (scope: unknown, roleId = fx.orgA.roles.employee.id) => ({
      email: freshEmail(),
      roleId,
      scope,
    });

    const own = await as.post<Body>(url(), body(deptScope()));
    expect(own.status, own.text).toBe(201);
    expect(
      (await as.post<Body>(url(), body({ type: 'department', id: otherDept.id }))).status,
    ).toBe(403);
    expect(
      (await as.post<Body>(url(), { email: freshEmail(), roleId: fx.orgA.roles.employee.id }))
        .status,
    ).toBe(403); // organization-wide
    expect((await as.post<Body>(url(), body(deptScope(), fx.orgA.roles.executive.id))).status).toBe(
      403,
    ); // above their own authority

    // They only see and manage invitations of their own department.
    const foreign = await createInvite(freshEmail('foreign')); // owner's invitation, same department
    const inOther = await asOwnerA().post<Body>(
      url(),
      body({ type: 'department', id: otherDept.id }),
    );
    expect(inOther.status, inOther.text).toBe(201);
    const list = await as.get<Body>(url(), { query: { limit: 100 } });
    expect(list.status).toBe(200);
    const ids = list.body.items.map((i: Body) => i.id);
    expect(ids).toContain(own.body.id);
    expect(ids).toContain(foreign.id);
    expect(ids).not.toContain(inOther.body.id);
    expect((await as.post(`${url()}/${inOther.body.id}/revoke`)).status).toBe(403);
    expect((await as.post(`${url()}/${own.body.id}/revoke`)).status).toBe(200);
  });
});

describe('GET /organizations/:id/invitations', () => {
  it('lists with statuses and filters, never exposing hashes or tokens', async () => {
    const e1 = freshEmail('listp');
    const e2 = freshEmail('listr');
    const e3 = freshEmail('liste');
    const pending = await createInvite(e1);
    const revoked = await createInvite(e2);
    await asOwnerA().post(`${invitationsUrl()}/${revoked.id}/revoke`);
    const expired = await createInvite(e3);
    await expireInvitation(orgId('A'), expired.id);

    const all = await asOwnerA().get<Body>(invitationsUrl(), { query: { limit: 100 } });
    expect(all.status).toBe(200);
    const byEmail = new Map<string, Body>(all.body.items.map((i: Body) => [i.email, i]));
    expect(byEmail.get(e1)!.status).toBe('pending');
    expect(byEmail.get(e2)!.status).toBe('revoked');
    expect(byEmail.get(e3)!.status).toBe('expired');
    expect(all.text).not.toContain(pending.token);
    expect(all.text).not.toMatch(/tokenHash|token_hash|inviteLink/);

    const onlyPending = await asOwnerA().get<Body>(invitationsUrl(), {
      query: { status: 'pending', limit: 100 },
    });
    expect(onlyPending.body.items.every((i: Body) => i.status === 'pending')).toBe(true);
    expect(onlyPending.body.items.some((i: Body) => i.email === e1)).toBe(true);
    expect(onlyPending.body.items.some((i: Body) => i.email === e2)).toBe(false);

    expect(
      (await asOwnerA().get<Body>(invitationsUrl(), { query: { status: 'weird' } })).status,
    ).toBe(422);
  });

  it('is tenant isolated and permission guarded', async () => {
    const e = freshEmail('iso');
    await createInvite(e);
    const ownerB = client.as(fx.orgB.users.owner, orgId('B'), VERIFIED);
    const asB = await ownerB.get<Body>(invitationsUrl('B'), { query: { limit: 100 } });
    expect(asB.status).toBe(200);
    expect(asB.text).not.toContain(e);
    expect((await ownerB.get(invitationsUrl('A'))).status).toBe(404); // names another organization in the path
    expect(
      (await client.as(fx.orgA.users.employee, orgId('A'), VERIFIED).get(invitationsUrl())).status,
    ).toBe(403);
    expect((await client.anonymous(orgId('A')).get(invitationsUrl())).status).toBe(401);
  });
});

describe('revoke and resend', () => {
  it('revokes a pending invitation: accept then answers 410, the action is audited, and it is idempotent', async () => {
    const email = freshEmail();
    const inv = await createInvite(email);
    const res = await asOwnerA().post<Body>(`${invitationsUrl()}/${inv.id}/revoke`);
    expect(res.status, res.text).toBe(200);
    expect(res.body.status).toBe('revoked');
    expect((await asOwnerA().post<Body>(`${invitationsUrl()}/${inv.id}/revoke`)).status).toBe(200);

    const invitee = await newcomer(email);
    const accept = await acceptAs(invitee, inv.token);
    expect(accept.status).toBe(410);
    expect(accept.body.error.code).toBe('INVITATION_REVOKED');
    expect(await membershipCount(orgId('A'), invitee.id)).toBe(0);

    const audit = await sys(orgId('A'), (tx) =>
      tx.auditLog.findMany({ where: { resourceId: inv.id, operation: 'member.invite.revoke' } }),
    );
    expect(audit).toHaveLength(1);
  });

  it('cannot revoke an accepted invitation (409) or one of another organization (404)', async () => {
    const email = freshEmail();
    const inv = await createInvite(email);
    expect((await acceptAs(await newcomer(email), inv.token)).status).toBe(200);
    const res = await asOwnerA().post<Body>(`${invitationsUrl()}/${inv.id}/revoke`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVITATION_NOT_PENDING');

    const other = await createInvite(freshEmail());
    const asB = client.as(fx.orgB.users.owner, orgId('B'), VERIFIED);
    expect((await asB.post(`${invitationsUrl('B')}/${other.id}/revoke`)).status).toBe(404);
    expect((await asB.post(`${invitationsUrl('A')}/${other.id}/revoke`)).status).toBe(404);
    const pending = await asOwnerA().get<Body>(invitationsUrl(), {
      query: { status: 'pending', limit: 100 },
    });
    expect(pending.body.items.some((i: Body) => i.id === other.id)).toBe(true);
    expect(
      (
        await client
          .as(fx.orgA.users.employee, orgId('A'), VERIFIED)
          .post(`${invitationsUrl()}/${other.id}/revoke`)
      ).status,
    ).toBe(403);
  });

  it('resend issues a new single-use link, kills the old one and queues a new e-mail event', async () => {
    const email = freshEmail();
    const inv = await createInvite(email);
    const res = await asOwnerA().post<Body>(`${invitationsUrl()}/${inv.id}/resend`);
    expect(res.status, res.text).toBe(200);
    const newToken = tokenOf(res.body.inviteLink);
    expect(newToken).not.toBe(inv.token);

    const user = await newcomer(email);
    const old = await acceptAs(user, inv.token);
    expect(old.status).toBe(404);
    expect(old.body.error.code).toBe('INVITATION_NOT_FOUND');
    expect((await acceptAs(user, newToken)).status).toBe(200);

    const events = await sys(orgId('A'), (tx) =>
      tx.outboxEvent.findMany({ where: { resourceId: inv.id }, orderBy: { createdAt: 'asc' } }),
    );
    expect(events.map((e) => e.eventType)).toEqual([
      'invitation.created',
      'invitation.resent',
      'invitation.accepted',
    ]);
    expect(JSON.stringify(events)).not.toContain(newToken);
  });

  it('resend revives an expired invitation but not a revoked or accepted one', async () => {
    const email = freshEmail();
    const inv = await createInvite(email);
    await expireInvitation(orgId('A'), inv.id);
    const res = await asOwnerA().post<Body>(`${invitationsUrl()}/${inv.id}/resend`);
    expect(res.status, res.text).toBe(200);
    expect(res.body.status).toBe('pending');
    expect((await acceptAs(await newcomer(email), tokenOf(res.body.inviteLink))).status).toBe(200);
    expect((await asOwnerA().post<Body>(`${invitationsUrl()}/${inv.id}/resend`)).status).toBe(409);

    const revoked = await createInvite(freshEmail());
    await asOwnerA().post(`${invitationsUrl()}/${revoked.id}/revoke`);
    const again = await asOwnerA().post<Body>(`${invitationsUrl()}/${revoked.id}/resend`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVITATION_NOT_PENDING');
    expect(
      (await asOwnerA().post(`${invitationsUrl()}/00000000-0000-4000-8000-000000000000/resend`))
        .status,
    ).toBe(404);
  });
});

describe('GET /invites/:token (public preview)', () => {
  it('returns only the recipient-facing facts, without authentication', async () => {
    const email = freshEmail('preview');
    const inv = await createInvite(email);
    const res = await client.anonymous().get<Body>(`/api/v1/invites/${inv.token}`);
    expect(res.status, res.text).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      'email',
      'expiresAt',
      'invitedBy',
      'organization',
      'role',
      'scope',
      'status',
    ]);
    expect(res.body).toMatchObject({
      status: 'pending',
      organization: { name: fx.orgA.org.name },
      invitedBy: { name: fx.orgA.users.owner.displayName },
      role: { key: 'employee' },
      scope: { type: 'department', name: fx.orgA.department.name },
    });
    expect(res.body.email).toMatch(/^p•••@example\.test$/);
    expect(res.text).not.toContain(email);
    expect(res.text).not.toContain(orgId('A'));
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('reports expired and revoked invitations as such', async () => {
    const e = await createInvite(freshEmail());
    await expireInvitation(orgId('A'), e.id);
    expect((await client.anonymous().get<Body>(`/api/v1/invites/${e.token}`)).body.status).toBe(
      'expired',
    );
    const r = await createInvite(freshEmail());
    await asOwnerA().post(`${invitationsUrl()}/${r.id}/revoke`);
    expect((await client.anonymous().get<Body>(`/api/v1/invites/${r.token}`)).body.status).toBe(
      'revoked',
    );
  });

  it('answers unknown, malformed and oversized tokens with one identical 404', async () => {
    const shapes: string[] = [];
    for (const token of [
      'x'.repeat(43),
      'short',
      'a'.repeat(5000),
      'not%20a%20token',
      '..%2F..%2Fetc%2Fpasswd',
      '0'.repeat(64),
    ]) {
      const res = await client.anonymous().get<Body>(`/api/v1/invites/${token}`);
      expect(res.status, token).toBe(404);
      const { correlationId: _correlationId, ...rest } = res.body.error;
      shapes.push(JSON.stringify(rest));
    }
    expect(new Set(shapes).size).toBe(1);
    expect(JSON.parse(shapes[0]!).code).toBe('INVITATION_NOT_FOUND');
  });

  it('does not reveal the invitation of an unusable organization', async () => {
    const org = await factories.org({ name: `Suspended ${Date.now()}` });
    await factories.installDefaultRoles(org.id);
    const { token } = await factories.invitation(org.id);
    expect((await client.anonymous().get(`/api/v1/invites/${token}`)).status).toBe(200);
    await withSystem(
      (tx) => tx.organization.update({ where: { id: org.id }, data: { status: 'suspended' } }),
      {
        db: api.systemDb,
        context: { orgId: org.id },
      },
    );
    expect((await client.anonymous().get(`/api/v1/invites/${token}`)).status).toBe(404);
  });
});

describe('POST /invites/:token/accept', () => {
  it('creates the membership and role grant in one go, consumes the invitation and records audit + outbox', async () => {
    const email = freshEmail();
    const inv = await createInvite(email, 'team_lead');
    const user = await newcomer(email);
    const res = await acceptAs(user, inv.token);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      organizationId: orgId('A'),
      organizationName: fx.orgA.org.name,
      role: { key: 'team_lead' },
      scope: { type: 'department', id: fx.orgA.department.id },
    });

    const state = await sys(orgId('A'), async (tx) => ({
      memberships: await tx.membership.findMany({
        where: { organizationId: orgId('A'), userId: user.id },
        include: { grants: true },
      }),
      invitation: await tx.invitation.findUniqueOrThrow({ where: { id: inv.id } }),
      audit: await tx.auditLog.findMany({
        where: { organizationId: orgId('A'), actorUserId: user.id },
      }),
      events: await tx.outboxEvent.findMany({
        where: { organizationId: orgId('A'), resourceId: inv.id },
      }),
    }));
    expect(state.memberships).toHaveLength(1);
    expect(state.memberships[0]!.status).toBe('active');
    expect(state.memberships[0]!.departmentId).toBe(fx.orgA.department.id); // placed in the invited department
    expect(state.memberships[0]!.grants).toHaveLength(1);
    expect(state.memberships[0]!.grants[0]).toMatchObject({
      roleId: fx.orgA.roles.team_lead.id,
      scopeType: 'department',
      scopeId: fx.orgA.department.id,
      grantedByMembershipId: fx.orgA.memberships.owner.id,
      revokedAt: null,
    });
    expect(state.invitation.acceptedAt).not.toBeNull();
    expect(state.invitation.acceptedByUserId).toBe(user.id);
    expect(state.audit.map((a) => a.operation).sort()).toEqual([
      'grant.create',
      'member.invite.accept',
    ]);
    expect(state.events.map((e) => e.eventType)).toContain('invitation.accepted');

    // The new member can now act in the organization with the granted role.
    const me = await client.as(user, orgId('A'), VERIFIED).get<Body>('/api/v1/me');
    expect(me.status).toBe(200);
    expect(me.body.activeOrganization.roles.map((r: Body) => r.key)).toEqual(['team_lead']);
  });

  it('matches the e-mail case-insensitively', async () => {
    const email = freshEmail('casey');
    const inv = await createInvite(email);
    const user = await factories.user({ issuer: issuer.issuer, email });
    const res = await client
      .as(user, null, { claims: { email_verified: true, email: email.toUpperCase() } })
      .post<Body>(`/api/v1/invites/${inv.token}/accept`);
    expect(res.status, res.text).toBe(200);
  });

  it('requires authentication (401)', async () => {
    const inv = await createInvite(freshEmail());
    expect(
      (await client.anonymous().post<Body>(`/api/v1/invites/${inv.token}/accept`)).status,
    ).toBe(401);
    expect(
      (await client.withToken('garbage').post<Body>(`/api/v1/invites/${inv.token}/accept`)).status,
    ).toBe(401);
  });

  it('rejects reuse (410) by the same or by another account', async () => {
    const email = freshEmail();
    const inv = await createInvite(email);
    const user = await newcomer(email);
    expect((await acceptAs(user, inv.token)).status).toBe(200);
    const again = await acceptAs(user, inv.token);
    expect(again.status).toBe(410);
    expect(again.body.error.code).toBe('INVITATION_ALREADY_USED');
    const stranger = await newcomer();
    expect((await acceptAs(stranger, inv.token)).status).toBe(410);
    expect(await membershipCount(orgId('A'), user.id)).toBe(1);
    expect(await membershipCount(orgId('A'), stranger.id)).toBe(0);
  });

  it('rejects an expired invitation (410) and creates nothing', async () => {
    const email = freshEmail();
    const inv = await createInvite(email);
    await expireInvitation(orgId('A'), inv.id);
    const user = await newcomer(email);
    const res = await acceptAs(user, inv.token);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('INVITATION_EXPIRED');
    expect(await membershipCount(orgId('A'), user.id)).toBe(0);
  });

  it('rejects the wrong account (403), keeps the invitation usable for the right one and audits the attempt', async () => {
    const email = freshEmail('right');
    const inv = await createInvite(email);
    const wrong = await newcomer(freshEmail('wrong'));
    const res = await acceptAs(wrong, inv.token);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('INVITATION_EMAIL_MISMATCH');
    expect(res.text).not.toContain(email);
    expect(await membershipCount(orgId('A'), wrong.id)).toBe(0);
    const row = await sys(orgId('A'), (tx) =>
      tx.invitation.findUniqueOrThrow({ where: { id: inv.id } }),
    );
    expect(row.acceptedAt).toBeNull();
    const denied = await sys(orgId('A'), (tx) =>
      tx.auditLog.findMany({ where: { actorUserId: wrong.id, outcome: 'denied' } }),
    );
    expect(denied).toHaveLength(1);
    expect(denied[0]!.operation).toBe('member.invite.accept');
    expect((await acceptAs(await newcomer(email), inv.token)).status).toBe(200);
  });

  it('requires a verified e-mail (403)', async () => {
    const email = freshEmail();
    const inv = await createInvite(email);
    const user = await newcomer(email);
    const res = await acceptAs(user, inv.token, { verified: false });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    expect(await membershipCount(orgId('A'), user.id)).toBe(0);
  });

  it('answers unknown and malformed tokens with 404', async () => {
    const user = await newcomer();
    for (const token of ['x'.repeat(43), 'short', 'a'.repeat(3000)]) {
      const res = await acceptAs(user, token);
      expect(res.status, token.slice(0, 10)).toBe(404);
      expect(res.body.error.code).toBe('INVITATION_NOT_FOUND');
    }
  });

  it("a token for org A used under org B's context acts in A only and never touches B", async () => {
    const email = freshEmail();
    const inv = await createInvite(email);
    // The invitee is already an active member of B and sends B as the active organization.
    const user = await factories.user({ issuer: issuer.issuer, email });
    const membershipB = await factories.membership(orgId('B'), user.id);
    await factories.grantRole(orgId('B'), membershipB.id, 'employee', { type: 'organization' });
    const bBefore = await sys(orgId('B'), (tx) =>
      tx.membership.count({ where: { organizationId: orgId('B') } }),
    );

    const res = await acceptAs(user, inv.token, { org: orgId('B') });
    expect(res.status, res.text).toBe(200);
    expect(res.body.organizationId).toBe(orgId('A'));
    expect(await membershipCount(orgId('A'), user.id)).toBe(1);
    expect(
      await sys(orgId('B'), (tx) => tx.membership.count({ where: { organizationId: orgId('B') } })),
    ).toBe(bBefore);

    // At the database level B's tenant context cannot even see A's invitation.
    const visibleFromB = await api.db.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId: orgId('B'), userId: user.id });
      return tx.invitation.findFirst({ where: { tokenHash: hashInviteToken(inv.token) } });
    });
    expect(visibleFromB).toBeNull();
  });

  it('reports an existing member with 409 without consuming the invitation or touching their grants', async () => {
    const member = fx.orgA.users.employee;
    const { token, invitation } = await factories.invitation(orgId('A'), {
      email: member.email,
      roleKey: 'executive',
      invitedByMembershipId: fx.orgA.memberships.owner.id,
    });
    const before = await sys(orgId('A'), (tx) =>
      tx.membershipRoleGrant.count({ where: { organizationId: orgId('A') } }),
    );
    const res = await client
      .as(member, null, VERIFIED)
      .post<Body>(`/api/v1/invites/${token}/accept`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('ALREADY_MEMBER');
    expect(
      (
        await sys(orgId('A'), (tx) =>
          tx.invitation.findUniqueOrThrow({ where: { id: invitation.id } }),
        )
      ).acceptedAt,
    ).toBeNull();
    expect(
      await sys(orgId('A'), (tx) =>
        tx.membershipRoleGrant.count({ where: { organizationId: orgId('A') } }),
      ),
    ).toBe(before);
  });

  it('brings a removed member back on the same membership with only the invited role', async () => {
    const email = freshEmail();
    const user = await newcomer(email);
    expect((await acceptAs(user, (await createInvite(email)).token)).status).toBe(200);
    const find = () =>
      sys(orgId('A'), (tx) =>
        tx.membership.findFirstOrThrow({
          where: { organizationId: orgId('A'), userId: user.id },
          include: { grants: true },
        }),
      );
    const first = await find();
    const inChannel = await sys(orgId('A'), async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${user.id}, true)`; // only its people see it
      const channel = await tx.chatChannel.create({
        data: {
          organizationId: orgId('A'),
          kind: 'channel',
          visibility: 'private',
          name: `back ${randomUUID().slice(0, 8)}`,
          createdByUserId: user.id,
        },
      });
      return tx.chatChannelMember.create({
        data: { organizationId: orgId('A'), channelId: channel.id, userId: user.id },
      });
    });
    const removed = await asOwnerA().delete(`/api/v1/members/${first.id}`);
    expect(removed.status, removed.text).toBeLessThan(300);
    expect((await find()).removedAt).not.toBeNull();

    const again = await createInvite(email);
    expect((await acceptAs(user, again.token)).status).toBe(200);
    const back = await find();
    expect(back).toMatchObject({ id: first.id, status: 'active', removedAt: null });
    expect(back.grants).toHaveLength(1);
    // The private channel they were in is not theirs any more.
    const row = await sys(orgId('A'), (tx) =>
      tx.chatChannelMember.findUniqueOrThrow({ where: { id: inChannel.id } }),
    );
    expect(row.joined).toBe(false);
  });

  it('never reactivates a suspended member through an invitation', async () => {
    const user = await factories.user({ issuer: issuer.issuer });
    const membership = await factories.membership(orgId('A'), user.id, { status: 'suspended' });
    const { token } = await factories.invitation(orgId('A'), {
      email: user.email,
      roleKey: 'executive', // may be given for the whole organization, so the invitation itself is good
      invitedByMembershipId: fx.orgA.memberships.owner.id,
    });
    const res = await acceptAs(user, token);
    expect(res.status).toBe(409);
    expect(
      (
        await sys(orgId('A'), (tx) =>
          tx.membership.findUniqueOrThrow({ where: { id: membership.id } }),
        )
      ).status,
    ).toBe('suspended');
  });

  it('treats an invitation from an inviter who lost access as revoked', async () => {
    const inviter = await factories.user({ issuer: issuer.issuer });
    const m = await factories.membership(orgId('A'), inviter.id, { status: 'suspended' });
    const email = freshEmail();
    const { token } = await factories.invitation(orgId('A'), {
      email,
      invitedByMembershipId: m.id,
    });
    const res = await acceptAs(await newcomer(email), token);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('INVITATION_REVOKED');
  });

  /** A department manager of Org A's department, and the employee invitation they sent. */
  async function invitedByManager() {
    const user = await factories.user({ issuer: issuer.issuer });
    const membership = await factories.membership(orgId('A'), user.id);
    await factories.grantRole(orgId('A'), membership.id, 'department_manager', {
      type: 'department',
      id: fx.orgA.department.id,
    });
    const email = freshEmail();
    const res = await client.as(user, orgId('A'), VERIFIED).post<Body>(invitationsUrl(), {
      email,
      roleId: fx.orgA.roles.employee.id,
      scope: deptScope(),
    });
    expect(res.status, res.text).toBe(201);
    return {
      user,
      membership,
      email,
      id: res.body.id as string,
      token: tokenOf(res.body.inviteLink),
    };
  }
  const refusedWith = async (email: string, token: string) => {
    const res = await acceptAs(await newcomer(email), token);
    expect(res.status, res.text).toBe(410);
    expect(res.body.error.code).toBe('INVITATION_REVOKED');
  };
  const revocations = (id: string) =>
    sys(orgId('A'), (tx) =>
      tx.auditLog.findMany({ where: { operation: 'member.invite.revoke', resourceId: id } }),
    );

  it('removing the inviter revokes their open invitations', async () => {
    const i = await invitedByManager();
    const removed = await asOwnerA().delete(`/api/v1/members/${i.membership.id}`, { body: {} });
    expect(removed.ok, removed.text).toBe(true);
    const row = await sys(orgId('A'), (tx) =>
      tx.invitation.findUniqueOrThrow({ where: { id: i.id } }),
    );
    expect(row.revokedAt).not.toBeNull();
    expect((await revocations(i.id)).map((r) => r.summary)).toEqual([
      expect.objectContaining({ reason: 'inviter_removed' }),
    ]);
    await refusedWith(i.email, i.token);
  });

  it('suspending the inviter revokes them too, and reactivation does not bring them back', async () => {
    const i = await invitedByManager();
    const url = `/api/v1/members/${i.membership.id}`;
    expect((await asOwnerA().post(`${url}/suspend`, {})).status).toBe(200);
    expect((await revocations(i.id)).map((r) => r.summary)).toEqual([
      expect.objectContaining({ reason: 'inviter_suspended' }),
    ]);
    expect((await asOwnerA().post(`${url}/reactivate`, {})).status).toBe(200);
    await refusedWith(i.email, i.token);
  });

  it('an invitation without an inviter is refused', async () => {
    const email = freshEmail();
    const { token } = await factories.invitation(orgId('A'), { email });
    await refusedWith(email, token);
  });

  it('an inviter who lost the role that let them invite is refused at acceptance, audited, until an owner resends', async () => {
    const i = await invitedByManager();
    await sys(orgId('A'), (tx) =>
      tx.membershipRoleGrant.updateMany({
        where: { membershipId: i.membership.id },
        data: { revokedAt: new Date() },
      }),
    );
    await refusedWith(i.email, i.token);
    const denied = await sys(orgId('A'), (tx) =>
      tx.auditLog.findMany({
        where: { operation: 'member.invite.accept', resourceId: i.id, outcome: 'denied' },
      }),
    );
    expect(denied.map((r) => r.summary)).toEqual([{ reason: 'no_member_invite_in_scope' }]);

    const again = await asOwnerA().post<Body>(`${invitationsUrl()}/${i.id}/resend`);
    expect(again.status, again.text).toBe(200);
    const accepted = await acceptAs(await newcomer(i.email), tokenOf(again.body.inviteLink));
    expect(accepted.status, accepted.text).toBeLessThan(300);
  });

  it('refuses an organization that is no longer active', async () => {
    const org = await factories.org({ name: `Archived ${Date.now()}` });
    await factories.installDefaultRoles(org.id);
    const email = freshEmail();
    const { token } = await factories.invitation(org.id, { email });
    await withSystem(
      (tx) => tx.organization.update({ where: { id: org.id }, data: { status: 'archived' } }),
      {
        db: api.systemDb,
        context: { orgId: org.id },
      },
    );
    const res = await acceptAs(await newcomer(email), token);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('ORGANIZATION_UNAVAILABLE');
  });

  it('race: parallel accepts of one invitation yield exactly one success, one membership and one grant', async () => {
    const email = freshEmail('race');
    const inv = await createInvite(email);
    const user = await newcomer(email);
    const results = await Promise.all(Array.from({ length: 10 }, () => acceptAs(user, inv.token)));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 410)).toHaveLength(9);
    expect(await membershipCount(orgId('A'), user.id)).toBe(1);
    const grants = await sys(orgId('A'), (tx) =>
      tx.membershipRoleGrant.count({
        where: { organizationId: orgId('A'), membership: { userId: user.id } },
      }),
    );
    expect(grants).toBe(1);
    const accepted = await sys(orgId('A'), (tx) =>
      tx.auditLog.count({
        where: {
          organizationId: orgId('A'),
          resourceId: inv.id,
          operation: 'member.invite.accept',
        },
      }),
    );
    expect(accepted).toBe(1);
  });

  it('race: the right account and several wrong accounts together yield exactly one success', async () => {
    const email = freshEmail('mix');
    const inv = await createInvite(email);
    const right = await newcomer(email);
    const wrong = await Promise.all(Array.from({ length: 4 }, () => newcomer()));
    const results = await Promise.all([
      acceptAs(right, inv.token),
      ...wrong.map((w) => acceptAs(w, inv.token)),
      acceptAs(right, inv.token),
    ]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await membershipCount(orgId('A'), right.id)).toBe(1);
    for (const w of wrong) expect(await membershipCount(orgId('A'), w.id)).toBe(0);
  });

  it('race: accept versus revoke never leaves an invitation both accepted and revoked', async () => {
    for (let i = 0; i < 4; i += 1) {
      const email = freshEmail('rr');
      const inv = await createInvite(email);
      const user = await newcomer(email);
      const [accept, revoke] = await Promise.all([
        acceptAs(user, inv.token),
        asOwnerA().post<Body>(`${invitationsUrl()}/${inv.id}/revoke`),
      ]);
      const row = await sys(orgId('A'), (tx) =>
        tx.invitation.findUniqueOrThrow({ where: { id: inv.id } }),
      );
      expect(row.acceptedAt !== null && row.revokedAt !== null).toBe(false);
      if (accept.status === 200) {
        expect(revoke.status).toBe(409);
        expect(await membershipCount(orgId('A'), user.id)).toBe(1);
      } else {
        expect(accept.status).toBe(410);
        expect(revoke.status).toBe(200);
        expect(await membershipCount(orgId('A'), user.id)).toBe(0);
      }
    }
  });
});
