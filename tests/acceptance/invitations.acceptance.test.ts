/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto';
import {
  loadInvitationDeliveryConfig,
  createInMemoryLedger,
  sendInvitationEmail,
} from '@plan/notifications';
import { createMemoryTransport } from '@plan/notifications/testing';
import type { TwoOrgsFixture } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  APP_URL,
  auditRows,
  bodyOf,
  bootWorld,
  expectError,
  expectOk,
  type World,
} from './support/harness.js';
import { routes } from './support/routes.js';

/**
 * Spec p.17 "Organization and access" (invite members) and p.2 "Invitation tokens are single-use, expire, and are bound to
 * the organization and intended email." Task 1.10 test list: reuse, expiry, wrong email, wrong org, race on double accept.
 */
let w: World;
let t: TwoOrgsFixture;
let seq = 0;
const email = (label: string): string =>
  `${label}-${Date.now().toString(36)}-${++seq}@invitees.test`;
const tokenOf = (inviteLink: string): string =>
  decodeURIComponent(inviteLink.split('/').pop() as string);
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

beforeAll(async () => {
  w = await bootWorld();
  t = await w.freshTenants();
});
afterAll(async () => {
  await w?.close();
});

/**
 * Owner of org A invites `address` into org A as `roleKey` (default employee) at the organization's department scope
 * (default roles other than Owner/Executive cannot exist organization-wide). Returns the issued invitation + token.
 */
async function invite(
  address: string,
  roleKey: 'employee' | 'project_manager' | 'team_lead' = 'employee',
  org = t.orgA,
) {
  const res = await w.as(org.users.owner, org.id).post(routes.invitations(org.id), {
    email: address,
    roleId: org.roles[roleKey].id,
    scope: { type: 'department', id: org.department.id },
  });
  const body = expectOk(res, 201);
  return { invitation: body, token: tokenOf(body.inviteLink as string), id: body.id as string };
}

/** Moves an invitation into the past (the table requires expires_at > created_at, so both move). */
const expire = (id: string) =>
  w.inOrg(t.orgA.id, (tx) =>
    tx.invitation.update({
      where: { id },
      data: {
        createdAt: new Date(Date.now() - 2 * 86_400_000),
        expiresAt: new Date(Date.now() - 1000),
      },
    }),
  );

describe('issuing an invitation', () => {
  it('an owner invites by e-mail: pending, bound to the organization, role and address; only the token hash is stored', async () => {
    const address = email('issue');
    const { invitation, token } = await invite(address);
    expect(invitation.email).toBe(address);
    expect(invitation.status).toBe('pending');
    expect(invitation.role.key).toBe('employee');
    expect(invitation.scope).toMatchObject({ type: 'department', id: t.orgA.department.id });
    expect(invitation.inviteLink).toBe(`${APP_URL}/invites/${token}`);
    expect(new Date(invitation.expiresAt).getTime()).toBeGreaterThan(Date.now());

    const stored = await w.inOrg(t.orgA.id, (tx) =>
      tx.invitation.findUniqueOrThrow({ where: { id: invitation.id } }),
    );
    expect(stored.organizationId).toBe(t.orgA.id);
    expect(stored.email).toBe(address);
    expect(stored.tokenHash).toBe(sha256(token));
    expect(JSON.stringify(stored)).not.toContain(token);

    const list = bodyOf(
      await w.as(t.orgA.users.owner, t.orgA.id).get(routes.invitations(t.orgA.id)),
    );
    expect(list.items.map((i: any) => i.id)).toContain(invitation.id);
    expect(JSON.stringify(list)).not.toContain(token);

    const audit = await auditRows(w, t.orgA.id, {
      operation: 'member.invite',
      resourceId: invitation.id,
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actorUserId).toBe(t.orgA.users.owner.id);
    expect(JSON.stringify(audit[0]?.summary)).not.toContain(token);
  });

  it('the invitation e-mail reaches the invitee exactly once, with a link to /invites/<token> and no token in the outbox', async () => {
    const address = email('mail');
    const { token, id } = await invite(address);
    const event = await w.inOrg(t.orgA.id, (tx) =>
      tx.outboxEvent.findFirstOrThrow({
        where: { eventType: 'invitation.created', resourceId: id },
      }),
    );
    expect(JSON.stringify(event.payload)).not.toContain(token);

    const transport = createMemoryTransport();
    const deps = {
      transport,
      ledger: createInMemoryLedger(),
      config: loadInvitationDeliveryConfig(process.env),
    };
    const outbox = {
      id: event.id,
      organizationId: event.organizationId,
      eventType: event.eventType,
      payload: event.payload,
    };
    expect((await sendInvitationEmail(outbox, deps)).status).toBe('sent');
    expect((await sendInvitationEmail(outbox, deps)).status).toBe('duplicate'); // outbox redelivery is harmless
    expect(transport.sent).toHaveLength(1);
    const message = transport.sent[0]!;
    expect(message.to).toBe(address);
    expect(message.text).toContain(`${APP_URL}/invites/${token}`);
    expect(message.html).toContain(`${APP_URL}/invites/${token}`);
    expect(message.text).toContain('Org A');
  });

  it('is limited by who may invite, and into which role', async () => {
    const { orgA } = t;
    const scope = { type: 'department', id: orgA.department.id };
    // Employees cannot invite at all.
    expectError(
      await w.as(orgA.users.employee, orgA.id).post(routes.invitations(orgA.id), {
        email: email('denied'),
        roleId: orgA.roles.employee.id,
        scope,
      }),
      403,
    );
    // A role can only be invited at a scope where it may exist: Employee is never organization-wide.
    expectError(
      await w.as(orgA.users.owner, orgA.id).post(routes.invitations(orgA.id), {
        email: email('org-wide'),
        roleId: orgA.roles.employee.id,
      }),
      403,
      'DELEGATION_DENIED',
    );
    // The owner role is only ever assigned by ownership transfer.
    expectError(
      await w.as(orgA.users.owner, orgA.id).post(routes.invitations(orgA.id), {
        email: email('owner-role'),
        roleId: orgA.roles.owner.id,
      }),
      422,
      'ROLE_NOT_INVITABLE',
    );
    // A department manager may invite into roles it could itself grant, not above its own authority.
    const dm = w.as(orgA.users.department_manager, orgA.id);
    expectOk(
      await dm.post(routes.invitations(orgA.id), {
        email: email('dm-ok'),
        roleId: orgA.roles.employee.id,
        scope,
      }),
      201,
    );
    const above = await dm.post(routes.invitations(orgA.id), {
      email: email('dm-above'),
      roleId: orgA.roles.marketing_manager.id,
      scope,
    });
    expectError(above, 403, 'DELEGATION_DENIED');
    // Nor into any other staff role, even one that carries less than the manager holds.
    const custom = await w.factories.role(orgA.id, { permissions: ['project.read'] });
    expectError(
      await dm.post(routes.invitations(orgA.id), {
        email: email('dm-custom'),
        roleId: custom.id,
        scope,
      }),
      403,
      'DELEGATION_DENIED',
    );
    const denied = await auditRows(w, orgA.id, { operation: 'member.invite', outcome: 'denied' });
    expect(denied.length).toBeGreaterThan(0);
  });

  it('validates input and refuses duplicates', async () => {
    const { orgA } = t;
    const owner = w.as(orgA.users.owner, orgA.id);
    const scope = { type: 'department', id: orgA.department.id };
    const employee = orgA.roles.employee.id;
    expectError(
      await owner.post(routes.invitations(orgA.id), {
        email: 'not-an-email',
        roleId: employee,
        scope,
      }),
      422,
      'VALIDATION_FAILED',
    );
    expectError(
      await owner.post(routes.invitations(orgA.id), { email: email('x'), scope }),
      422,
      'VALIDATION_FAILED',
    );
    expectError(
      await owner.post(routes.invitations(orgA.id), {
        email: email('x'),
        roleId: employee,
        scope,
        admin: true,
      }),
      422,
      'VALIDATION_FAILED',
    );
    expectError(
      await owner.post(routes.invitations(orgA.id), {
        email: email('x'),
        roleId: employee,
        scope: { type: 'department' },
      }),
      422,
      'VALIDATION_FAILED',
    );
    const address = email('dup');
    await invite(address);
    expectError(
      await owner.post(routes.invitations(orgA.id), {
        email: address.toUpperCase(),
        roleId: employee,
        scope,
      }),
      409,
      'INVITATION_PENDING_EXISTS',
    );
    // Someone who already belongs cannot be invited again.
    expectError(
      await owner.post(routes.invitations(orgA.id), {
        email: orgA.users.employee.email,
        roleId: employee,
        scope,
      }),
      409,
      'ALREADY_MEMBER',
    );
    // The scope must exist in this organization.
    const foreign = await owner.post(routes.invitations(orgA.id), {
      email: email('foreign-scope'),
      roleId: employee,
      scope: { type: 'department', id: t.orgB.department.id },
    });
    expect([404, 422]).toContain(foreign.status);
    expect(foreign.ok).toBe(false);
  });

  it('is bound to the inviting organization: a role of another organization is unknown, a foreign :id is concealed', async () => {
    const { orgA, orgB } = t;
    const ownerB = w.as(orgB.users.owner, orgB.id);
    const scopeB = { type: 'department', id: orgB.department.id };
    expectError(
      await ownerB.post(routes.invitations(orgB.id), {
        email: email('x-role'),
        roleId: orgA.roles.employee.id,
        scope: scopeB,
      }),
      404,
    );
    expectError(
      await ownerB.post(routes.invitations(orgA.id), {
        email: email('x-path'),
        roleId: orgB.roles.employee.id,
        scope: scopeB,
      }),
      404,
    );
    expectError(await ownerB.get(routes.invitations(orgA.id)), 404);
    expectError(
      await w.as(orgB.users.owner, orgA.id).get(routes.invitations(orgA.id)),
      403,
      'NOT_A_MEMBER',
    );
  });
});

describe('accepting an invitation', () => {
  it('a new person previews, signs in with their own identity, accepts, and gets exactly the invited role', async () => {
    const address = email('newhire');
    const { token, id } = await invite(address, 'team_lead');

    // Public preview: enough to decide, nothing to harvest.
    const preview = await w.http.anonymous().get(routes.invitePreview(token));
    const p = expectOk(preview);
    expect(p).toMatchObject({
      status: 'pending',
      organization: { name: expect.stringContaining('Org A') },
    });
    expect(p.role.key).toBe('team_lead');
    expect(p.email).not.toBe(address); // masked
    expect(p.email.endsWith('@invitees.test')).toBe(true);
    expect(preview.text).not.toContain(t.orgA.id);
    expect(preview.text).not.toContain(sha256(token));
    expect(preview.headers.get('cache-control')).toBe('no-store');

    const person = w.newcomer(address);
    // Before accepting: an identity, no access.
    expectError(
      await person.client(t.orgA.id).get(routes.organization(t.orgA.id)),
      403,
      'NOT_A_MEMBER',
    );

    const accepted = expectOk(await person.client().post(routes.inviteAccept(token)));
    expect(accepted).toMatchObject({ organizationId: t.orgA.id, role: { key: 'team_lead' } });

    const me = bodyOf(await person.client(t.orgA.id).get(routes.me));
    expect(me.activeOrganization.roles.map((r: any) => r.key)).toEqual(['team_lead']);
    const grants = await w.inOrg(t.orgA.id, (tx) =>
      tx.membershipRoleGrant.findMany({
        where: { membershipId: accepted.membershipId, revokedAt: null },
        include: { role: true },
      }),
    );
    expect(grants.map((g) => [g.role.key, g.scopeType, g.scopeId])).toEqual([
      ['team_lead', 'department', t.orgA.department.id],
    ]);
    expect(me.memberships.map((m: any) => m.organizationId)).toEqual([t.orgA.id]);
    expectOk(await person.client(t.orgA.id).get(routes.organization(t.orgA.id)));
    // The role is exactly team_lead: no member administration.
    expectError(await person.client(t.orgA.id).get(routes.members), 403);

    const status = await w
      .as(t.orgA.users.owner, t.orgA.id)
      .get(routes.invitations(t.orgA.id), { query: { status: 'accepted' } });
    expect(bodyOf(status).items.map((i: any) => i.id)).toContain(id);

    const ops = (await auditRows(w, t.orgA.id, { resourceId: id })).map((r) => r.operation);
    expect(ops).toEqual(['member.invite', 'member.invite.accept']);
    const grantAudit = (await auditRows(w, t.orgA.id, { operation: 'grant.create' })).filter(
      (r) =>
        (r.summary as any)?.via === 'invitation' &&
        (r.summary as any)?.membershipId === accepted.membershipId,
    );
    expect(grantAudit).toHaveLength(1);
  });

  it('the e-mail address matches case-insensitively', async () => {
    const address = email('MixedCase');
    const { token } = await invite(address);
    const person = w.newcomer(address.toLowerCase());
    expectOk(await person.client().post(routes.inviteAccept(token)));
  });

  describe('single use', () => {
    it('the same link cannot be used twice, by the same person or by another identity with the same address', async () => {
      const address = email('reuse');
      const { token } = await invite(address);
      const first = w.newcomer(address);
      expectOk(await first.client().post(routes.inviteAccept(token)));
      expectError(
        await first.client().post(routes.inviteAccept(token)),
        410,
        'INVITATION_ALREADY_USED',
      );
      const impostor = w.newcomer(address);
      expectError(
        await impostor.client().post(routes.inviteAccept(token)),
        410,
        'INVITATION_ALREADY_USED',
      );
      const memberships = await w.inOrg(t.orgA.id, (tx) =>
        tx.membership.count({ where: { user: { email: address } } }),
      );
      expect(memberships).toBe(1);
    });

    it('a race on double accept produces exactly one membership (different identities and the same identity)', async () => {
      for (const sameIdentity of [false, true]) {
        const address = email(sameIdentity ? 'race-same' : 'race-two');
        const { token, id } = await invite(address);
        const a = w.newcomer(address);
        const b = sameIdentity ? a : w.newcomer(address);
        const results = await Promise.all(
          [a, b, a, b].map((p) => p.client().post(routes.inviteAccept(token))),
        );
        const ok = results.filter((r) => r.status === 200);
        expect(
          ok,
          results.map((r) => `${r.status} ${r.text.slice(0, 120)}`).join('\n'),
        ).toHaveLength(1);
        for (const r of results.filter((x) => x.status !== 200)) {
          expect([409, 410]).toContain(r.status);
        }
        const rows = await w.inOrg(t.orgA.id, async (tx) => ({
          members: await tx.membership.count({ where: { user: { email: address } } }),
          grants: await tx.membershipRoleGrant.count({
            where: { membership: { user: { email: address } }, revokedAt: null },
          }),
          accepted: await tx.auditLog.count({
            where: { operation: 'member.invite.accept', resourceId: id, outcome: 'success' },
          }),
        }));
        expect(rows).toEqual({ members: 1, grants: 1, accepted: 1 });
      }
    });
  });

  describe('expiry', () => {
    it('an expired link is refused (410), even though it was valid when issued; the preview says expired', async () => {
      const address = email('expired');
      const { token, id } = await invite(address);
      await expire(id);
      expect(bodyOf(await w.http.anonymous().get(routes.invitePreview(token))).status).toBe(
        'expired',
      );
      const person = w.newcomer(address);
      expectError(
        await person.client().post(routes.inviteAccept(token)),
        410,
        'INVITATION_EXPIRED',
      );
      expect(
        await w.inOrg(t.orgA.id, (tx) =>
          tx.membership.count({ where: { user: { email: address } } }),
        ),
      ).toBe(0);
    });

    it('a resend issues a fresh link and the old one stops working', async () => {
      const address = email('resend');
      const { token: oldToken, id } = await invite(address);
      await expire(id);
      const owner = w.as(t.orgA.users.owner, t.orgA.id);
      const resent = expectOk(await owner.post(routes.invitationResend(t.orgA.id, id)));
      const newToken = tokenOf(resent.inviteLink);
      expect(newToken).not.toBe(oldToken);
      const person = w.newcomer(address);
      expectError(
        await person.client().post(routes.inviteAccept(oldToken)),
        404,
        'INVITATION_NOT_FOUND',
      );
      expectOk(await person.client().post(routes.inviteAccept(newToken)));
    });
  });

  describe('bound to the intended e-mail', () => {
    it('someone else holding the link cannot accept (403) and the attempt is audited', async () => {
      const address = email('bound');
      const { token, id } = await invite(address);
      const thief = w.newcomer(email('thief'));
      expectError(
        await thief.client().post(routes.inviteAccept(token)),
        403,
        'INVITATION_EMAIL_MISMATCH',
      );
      expect(
        await w.inOrg(t.orgA.id, (tx) =>
          tx.membership.count({ where: { user: { email: thief.email } } }),
        ),
      ).toBe(0);
      const denied = await auditRows(w, t.orgA.id, {
        operation: 'member.invite.accept',
        resourceId: id,
        outcome: 'denied',
      });
      expect(denied).toHaveLength(1);
      // The rightful person can still use the link afterwards.
      expectOk(await w.newcomer(address).client().post(routes.inviteAccept(token)));
    });

    it('an unverified e-mail claim cannot accept, even when the address matches', async () => {
      const address = email('unverified');
      const { token } = await invite(address);
      const person = w.newcomer(address, { emailVerified: false });
      expectError(
        await person.client().post(routes.inviteAccept(token)),
        403,
        'EMAIL_NOT_VERIFIED',
      );
      expectOk(await w.newcomer(address).client().post(routes.inviteAccept(token)));
    });

    it('an existing member of another organization joins this one with the same identity, and keeps both', async () => {
      const { orgA, orgB } = t;
      const address = orgB.users.employee.email; // already a member of org B
      const { token } = await invite(address);
      const res = await w.as(orgB.users.employee, null).post(routes.inviteAccept(token));
      expect(expectOk(res).organizationId).toBe(orgA.id);
      const mine = bodyOf(
        await w.as(orgB.users.employee, null).get(routes.myOrganizations),
      ).organizations;
      expect(mine.map((m: any) => m.organizationId).sort()).toEqual([orgA.id, orgB.id].sort());
    });
  });

  describe('bound to the inviting organization', () => {
    it('an org A link only ever creates an org A membership, whatever organization the caller names', async () => {
      const address = email('wrong-org');
      const { token } = await invite(address);
      const person = w.newcomer(address);
      const res = await person.client(t.orgB.id).post(routes.inviteAccept(token)); // X-Org-Id of org B is ignored
      expect(expectOk(res).organizationId).toBe(t.orgA.id);
      expectError(
        await person.client(t.orgB.id).get(routes.organization(t.orgB.id)),
        403,
        'NOT_A_MEMBER',
      );
      expect(
        await w.inOrg(t.orgB.id, (tx) =>
          tx.membership.count({ where: { user: { email: address } } }),
        ),
      ).toBe(0);
    });

    it("another organization's owner cannot list, revoke or resend org A's invitations", async () => {
      const { orgA, orgB } = t;
      const { id, token } = await invite(email('shielded'));
      const ownerB = w.as(orgB.users.owner, orgB.id);
      expectError(await ownerB.post(routes.invitationRevoke(orgB.id, id)), 404);
      expectError(await ownerB.post(routes.invitationResend(orgB.id, id)), 404);
      expectError(await ownerB.post(routes.invitationRevoke(orgA.id, id)), 404);
      const list = bodyOf(await ownerB.get(routes.invitations(orgB.id)));
      expect(list.items.map((i: any) => i.id)).not.toContain(id);
      // ...and nothing changed: the link still works.
      const still = await w.http.anonymous().get(routes.invitePreview(token));
      expect(bodyOf(still).status).toBe('pending');
    });
  });

  describe('revocation and lost authority', () => {
    it('a revoked link is refused (410) and revoking is audited', async () => {
      const address = email('revoked');
      const { token, id } = await invite(address);
      const owner = w.as(t.orgA.users.owner, t.orgA.id);
      expect(expectOk(await owner.post(routes.invitationRevoke(t.orgA.id, id))).status).toBe(
        'revoked',
      );
      expectError(
        await w.newcomer(address).client().post(routes.inviteAccept(token)),
        410,
        'INVITATION_REVOKED',
      );
      expectError(
        await owner.post(routes.invitationResend(t.orgA.id, id)),
        409,
        'INVITATION_NOT_PENDING',
      );
      expect(
        await auditRows(w, t.orgA.id, { operation: 'member.invite.revoke', resourceId: id }),
      ).toHaveLength(1);
    });

    it('an invitation dies with the authority of the member who issued it', async () => {
      const { orgA } = t;
      const address = email('orphan');
      const issued = await w
        .as(orgA.users.department_manager, orgA.id)
        .post(routes.invitations(orgA.id), {
          email: address,
          roleId: orgA.roles.employee.id,
          scope: { type: 'department', id: orgA.department.id },
        });
      const { inviteLink } = expectOk(issued, 201);
      expectOk(
        await w
          .as(orgA.users.owner, orgA.id)
          .post(routes.suspend(orgA.memberships.department_manager.id), {}),
      );
      expectError(
        await w
          .newcomer(address)
          .client()
          .post(routes.inviteAccept(tokenOf(inviteLink))),
        410,
        'INVITATION_REVOKED',
      );
      expectOk(
        await w
          .as(orgA.users.owner, orgA.id)
          .post(routes.reactivate(orgA.memberships.department_manager.id), {}),
      );
    });
  });

  describe('hostile input', () => {
    it('unknown and malformed links are indistinguishable (404), and accepting needs a signed-in user', async () => {
      const unknown = await w.http.anonymous().get(routes.invitePreview('A'.repeat(43)));
      const malformed = await w.http.anonymous().get(routes.invitePreview('../../etc/passwd'));
      expectError(unknown, 404, 'INVITATION_NOT_FOUND');
      expectError(malformed, 404, 'INVITATION_NOT_FOUND');
      expect(bodyOf(unknown).error.message).toBe(bodyOf(malformed).error.message);
      expectError(
        await w.http.anonymous().post(routes.inviteAccept('A'.repeat(43))),
        401,
        'UNAUTHENTICATED',
      );
      expectError(
        await w
          .newcomer(email('probe'))
          .client()
          .post(routes.inviteAccept('A'.repeat(43))),
        404,
        'INVITATION_NOT_FOUND',
      );
    });
  });
});
