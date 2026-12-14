import 'reflect-metadata';
import { type ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';

// Fix wave 2 (task C): the "allow guest invitations" company setting is enforced by the invitations API. Guest and
// client roles (the client role and any role that opens the client portal) can be invited only while it is on;
// ordinary roles are never affected; the policy of one organization never reaches another.

let h: OrgAccessHarness;
let orgId: string;
let owner: ActingClient;
let manager: ActingClient; // department manager: may invite in their department only
let employee: ActingClient; // cannot invite anywhere
let employeeRoleId: string;
let guestRoleId: string;
let deptId: string;
let otherOrgId: string;
let other: ActingClient;
let otherGuestRoleId: string;
let projectId: string;
let otherProjectId: string;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const t = await h.freshOrg('GuestPolicy');
  orgId = t.org.id;
  deptId = (await h.factories.department(orgId, { name: 'Delivery' })).id;
  owner = h.api.as(t.owner.user, orgId, { claims: { email_verified: true } });
  manager = h.api.as(
    (await t.addMember('department_manager', { scope: { type: 'department', id: deptId } })).user,
    orgId,
    { claims: { email_verified: true } },
  );
  employee = h.api.as((await t.addMember('employee')).user, orgId, {
    claims: { email_verified: true },
  });
  employeeRoleId = t.roles.employee.id;
  guestRoleId = t.roles.client.id;
  projectId = (
    await owner.post<{ id: string }>('projects', {
      title: 'Guest policy',
      code: `GP${Math.floor(Math.random() * 9000) + 1000}`,
      ownerMembershipId: t.owner.membership.id,
      startDate: '2026-12-14',
      targetDate: '2027-03-31',
      visibility: 'members',
    })
  ).body.id;

  const o2 = await h.freshOrg('GuestPolicyOther');
  otherOrgId = o2.org.id;
  other = h.api.as(o2.owner.user, otherOrgId, { claims: { email_verified: true } });
  otherGuestRoleId = o2.roles.client.id;
  otherProjectId = (
    await other.post<{ id: string }>('projects', {
      title: 'Guest policy',
      code: `GP${Math.floor(Math.random() * 9000) + 1000}`,
      ownerMembershipId: o2.owner.membership.id,
      startDate: '2026-12-14',
      targetDate: '2027-03-31',
      visibility: 'members',
    })
  ).body.id;
});
afterAll(async () => {
  await h?.close();
});

let n = 0;
const email = (p: string) => `${p}-${Date.now().toString(36)}-${(n += 1)}@example.test`;
const invite = (c: ActingClient, org: string, roleId: string, scope?: object) =>
  c.post<{ id: string; error?: { code: string } }>(`organizations/${org}/invitations`, {
    email: email('guest'),
    roleId,
    ...(scope ? { scope } : {}),
  });
const setGuests = async (c: ActingClient, allow: boolean) => {
  const res = await c.patch('settings', { allowGuestInvites: allow });
  expect(res.status, res.text).toBe(200);
};

describe('allow guest invitations', () => {
  it('is on by default: a guest role can be invited and the policy says so', async () => {
    const policy = await owner.get<{ allowGuestInvites: boolean }>(
      `organizations/${orgId}/invitations/policy`,
    );
    expect(policy.status, policy.text).toBe(200);
    expect(policy.body.allowGuestInvites).toBe(true);
    const res = await invite(owner, orgId, guestRoleId, { type: 'project', id: projectId });
    expect(res.status, res.text).toBe(201);
  });

  it('when off, refuses a guest role with a clear error and leaves ordinary roles alone', async () => {
    await setGuests(owner, false);
    const policy = await owner.get<{ allowGuestInvites: boolean }>(
      `organizations/${orgId}/invitations/policy`,
    );
    expect(policy.body.allowGuestInvites).toBe(false);

    const refused = await invite(owner, orgId, guestRoleId, { type: 'project', id: projectId });
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body.error?.code).toBe('GUEST_INVITES_DISABLED');

    const ordinary = await invite(owner, orgId, employeeRoleId, { type: 'department', id: deptId });
    expect(ordinary.status, ordinary.text).toBe(201);
  });

  it('when off, a guest invitation sent earlier cannot be resent, but can still be revoked', async () => {
    await setGuests(owner, true);
    const sent = await invite(owner, orgId, guestRoleId, { type: 'project', id: projectId });
    expect(sent.status, sent.text).toBe(201);
    await setGuests(owner, false);
    const resend = await owner.post<{ error?: { code: string } }>(
      `organizations/${orgId}/invitations/${sent.body.id}/resend`,
    );
    expect(resend.status, resend.text).toBe(403);
    expect(resend.body.error?.code).toBe('GUEST_INVITES_DISABLED');
    const revoke = await owner.post(`organizations/${orgId}/invitations/${sent.body.id}/revoke`);
    expect(revoke.status, revoke.text).toBe(200);
  });

  it('turning it back on allows guests again', async () => {
    await setGuests(owner, true);
    const res = await invite(owner, orgId, guestRoleId, { type: 'project', id: projectId });
    expect(res.status, res.text).toBe(201);
  });

  it('the policy needs the right to invite, and the setting of one organization never reaches another', async () => {
    await setGuests(owner, false);
    // Another organization is unaffected by this one's setting.
    const theirs = await invite(other, otherOrgId, otherGuestRoleId, {
      type: 'project',
      id: otherProjectId,
    });
    expect(theirs.status, theirs.text).toBe(201);
    const theirPolicy = await other.get<{ allowGuestInvites: boolean }>(
      `organizations/${otherOrgId}/invitations/policy`,
    );
    expect(theirPolicy.body.allowGuestInvites).toBe(true);
    // A manager who may invite in a department can read the policy; naming another organization is refused.
    const mine = await manager.get<{ allowGuestInvites: boolean }>(
      `organizations/${orgId}/invitations/policy`,
    );
    expect(mine.status, mine.text).toBe(200);
    expect(mine.body.allowGuestInvites).toBe(false);
    const cross = await manager.get(`organizations/${otherOrgId}/invitations/policy`);
    expect([403, 404]).toContain(cross.status);
    // Someone who cannot invite anywhere cannot read it.
    expect((await employee.get(`organizations/${orgId}/invitations/policy`)).status).toBe(403);
  });
});
