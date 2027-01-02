import 'reflect-metadata';
import { withSystem } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { ConversationsService } from '../../modules/ai-agent/conversations.service.js';
import { PendingActionsService } from '../../modules/ai-agent/pending-actions.service.js';
import { McpTokensService } from '../../modules/mcp-server/mcp-tokens.service.js';
import { FeatureFlagsService } from '../../modules/tenant-settings/feature-flags.service.js';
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

  describe('tools (PC-04)', () => {
    const enable = async (orgId: string) => {
      await withSystem(
        (tx) =>
          tx.tenantFeatureFlag.createMany({
            data: ['mcp.server', 'ai', 'ai.agent'].map((key) => ({
              organizationId: orgId,
              key,
              enabled: true,
            })),
          }),
        { db: h.systemDb, context: { orgId } },
      );
      h.app.get(FeatureFlagsService).invalidate();
    };
    const callTool = async (orgId: string, token: string, name: string, args: unknown) => {
      const origin = h.api.baseUrl.replace(/\/api\/v1\/$/, '');
      const res = await fetch(`${origin}/api/v1/mcp/${orgId}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
      const body = (await res.json()) as { result: { content: { text: string }[] } };
      return body.result.content[0]!.text;
    };

    it('PAT cannot run grant_role under MFA enforcement; a sign-in with a second factor can ask', async () => {
      const fresh = await h.freshOrg('MFA tools');
      await enable(fresh.org.id);
      const mate = await fresh.addMember('employee');
      const role = await h.factories.role(fresh.org.id, {
        key: 'viewer_mfa',
        name: 'Viewer',
        permissions: ['project.read'],
      });
      const args = { id: mate.membership.id, roleId: role.id, scopeType: 'organization' };
      const actor = await h.actor(fresh.org.id, fresh.owner.user);
      const pat = await h.app
        .get(McpTokensService)
        .create(actor, { name: 'mfa', scopes: ['read', 'write'], expiresInDays: 30 });
      const { sub, email } = fresh.owner.user;
      const pwd = await h.issuer.mint({ sub, email, amr: ['pwd'] });
      const otp = await h.issuer.mint({ sub, email, amr: ['pwd', 'otp'] });
      expect(await callTool(fresh.org.id, pat.token, 'grant_role', args)).toMatch(/^MFA_REQUIRED/);
      expect(await callTool(fresh.org.id, pwd, 'grant_role', args)).toMatch(/^MFA_REQUIRED/);
      expect(JSON.parse(await callTool(fresh.org.id, otp, 'grant_role', args))).toMatchObject({
        status: 'approval_required',
      });
      // Reading stays open.
      expect(await callTool(fresh.org.id, pat.token, 'whoami', {})).not.toMatch(/^MFA_REQUIRED/);
    });

    it('the assistant card needs the second factor of the session that confirms it', async () => {
      const fresh = await h.freshOrg('MFA assistant');
      await enable(fresh.org.id);
      // Not the owner: a privileged role is stopped by the route already, this is about the action behind it.
      await h.factories.role(fresh.org.id, {
        key: 'settings_mfa',
        name: 'Settings',
        permissions: ['settings.manage', 'ai.use'],
      });
      const { user } = await fresh.addMember('settings_mfa');
      const as = (amr: string[]) => h.api.as(user, fresh.org.id, { claims: { amr } });
      const actor = await h.actor(fresh.org.id, user);
      const conversation = await h.app.get(ConversationsService).create(actor, 'MFA');
      const card = () =>
        h.app
          .get(PendingActionsService)
          .create(
            actor,
            conversation.id,
            'update_organization_settings',
            { allowGuestInvites: false },
            'Settings',
          );
      const refused = await as(['pwd']).post<{ action: { status: string } }>(
        `ai/agent/actions/${(await card()).id}/confirm`,
        {},
      );
      expect(refused.status, refused.text).toBe(200);
      expect(refused.body.action.status).toBe('failed');
      expect(refused.text).toContain('second factor');
      const done = await as(['pwd', 'otp']).post<{ action: { status: string } }>(
        `ai/agent/actions/${(await card()).id}/confirm`,
        {},
      );
      expect(done.status, done.text).toBe(200);
      expect(done.body.action.status, done.text).toBe('confirmed');
    });
  });
});
