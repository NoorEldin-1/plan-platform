import 'reflect-metadata';
import { withSystem } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit } from '../../modules/sprints/planning.test-support.js';

// Task 4.8a: MFA step-up for privileged operations, checked from the verified token (`amr` / `acr`) issued by a
// local OIDC issuer. Enforcement is configured exactly as an operator would (environment).

const ENV: Record<string, string> = {
  MFA_ENFORCEMENT: 'enforce',
  MFA_ACCEPTED_ACR: 'mfa',
};
const saved: Record<string, string | undefined> = {};

let h: OrgAccessHarness;
beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
const k = makeKit(() => h);
const { expectErr } = k;
const A = (): string => h.fx.orgA.id;
const owner = (claims: Record<string, unknown> = {}) =>
  h.api.as(h.fx.orgA.users.owner, A(), { claims });

describe('MFA step-up (MFA_ENFORCEMENT=enforce)', () => {
  it('an owner changing settings without a second factor gets 403 MFA_REQUIRED', async () => {
    const err = await expectErr(
      await owner({ amr: ['pwd'] }).patch('settings', { allowGuestInvites: false }),
      403,
      'MFA_REQUIRED',
    );
    expect(err.message).toMatch(/multi-factor/i);
    await expectErr(
      await owner().patch('settings', { allowGuestInvites: false }),
      403,
      'MFA_REQUIRED',
    );
  });

  it('the same change passes with amr otp / hwk, or with an accepted acr', async () => {
    for (const claims of [{ amr: ['pwd', 'otp'] }, { amr: ['hwk'] }, { acr: 'mfa' }]) {
      const res = await owner(claims).patch('settings', { allowGuestInvites: true });
      expect(res.status, `${JSON.stringify(claims)} ${res.text}`).toBe(200);
    }
    // An acr that is not configured as MFA does not count; nor does amr as a plain string.
    await expectErr(
      await owner({ acr: '1' }).patch('settings', { allowGuestInvites: true }),
      403,
      'MFA_REQUIRED',
    );
    await expectErr(
      await owner({ amr: 'otp' }).patch('settings', { allowGuestInvites: true }),
      403,
      'MFA_REQUIRED',
    );
  });

  it('reads stay available without MFA; the bulk audit export is privileged even as a GET', async () => {
    expect((await owner().get('settings')).status).toBe(200);
    expect((await owner().get('audit-logs')).status).toBe(200);
    await expectErr(await owner().get('audit-logs/export'), 403, 'MFA_REQUIRED');
    expect((await owner({ amr: ['otp'] }).get('audit-logs/export')).status).toBe(200);
  });

  it('the permission check comes first: a caller who may not act learns nothing about MFA', async () => {
    const employee = h.api.as(h.fx.orgA.users.employee, A());
    await expectErr(
      await employee.patch('settings', { allowGuestInvites: false }),
      403,
      'FORBIDDEN',
    );
    await expectErr(await employee.get('audit-logs/export'), 403, 'FORBIDDEN');
  });

  it('a privileged permission needs MFA whoever holds it; ordinary members are not asked', async () => {
    // A custom role holding settings.manage (not the owner role) is still asked for MFA.
    const fresh = await h.freshOrg('MFA custom');
    const role = await h.factories.role(fresh.org.id, {
      key: 'settings_admin',
      name: 'Settings admin',
      permissions: ['settings.manage'],
    });
    const admin = await fresh.addMember(role.key);
    await expectErr(
      await h.api.as(admin.user, fresh.org.id).patch('settings', { allowGuestInvites: false }),
      403,
      'MFA_REQUIRED',
    );
    // An employee (no privileged role, no privileged permission) is never asked.
    const employee = await fresh.addMember('employee');
    const res = await h.api.as(employee.user, fresh.org.id).get('support-access/active');
    expect(res.status, res.text).toBe(200);
  });

  it('granting support access is privileged', async () => {
    const operator = await h.factories.user({
      issuer: h.issuer.issuer,
      displayName: 'MFA operator',
    });
    const req = await h.api
      .as(operator, null, { claims: { realm_access: { roles: ['plan-platform-ops'] } } })
      .post<{ id: string }>('support-access/requests', {
        organizationId: A(),
        reason: 'MFA check',
        scope: ['project.read'],
        hours: 1,
      });
    expect(req.status, req.text).toBe(201);
    await expectErr(
      await owner().post(`support-access/grants/${req.body.id}/approve`, {}),
      403,
      'MFA_REQUIRED',
    );
    const ok = await owner({ amr: ['pwd', 'otp'] }).post(
      `support-access/grants/${req.body.id}/approve`,
      {},
    );
    expect(ok.status, ok.text).toBe(200);
    await withSystem(
      (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE support_access_grants SET status = 'revoked', ended_at = now() WHERE id = '${req.body.id}'`,
        ),
      { db: h.systemDb, context: { orgId: A() } },
    );
  });
});
