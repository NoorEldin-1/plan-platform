import 'reflect-metadata';
import { withSystem } from '@plan/database';
import type { UserHandle } from '@plan/testing';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { McpConnectionsService, type McpConnectionDto } from './mcp-connections.service.js';

// Connected AI apps (PA-05, PC-06, PC-09): a token of the MCP client opens the MCP endpoint only; people see and cut
// their own connections; whoever may suspend a member may cut that member's; suspension and a disabled login end all.

let h: OrgAccessHarness;
let base: string;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  base = (await h.app.getUrl()).replace('[::1]', '127.0.0.1');
});
afterAll(async () => {
  await h?.close();
});
afterEach(() => {
  h.app.get(McpConnectionsService).clock = () => new Date();
});

type Org = Awaited<ReturnType<OrgAccessHarness['freshOrg']>>;
type Access = { kind: string; id: string; name: string | null };

async function org(): Promise<Org> {
  const t = await h.freshOrg();
  await withSystem(
    (tx) =>
      tx.tenantFeatureFlag.create({
        data: { organizationId: t.org.id, key: 'mcp.server', enabled: true },
      }),
    { db: h.systemDb, context: { orgId: t.org.id } },
  );
  h.app.get(FeatureFlagsService).invalidate();
  return t;
}

const appToken = (u: UserHandle, sid: string | undefined = 'session-1'): Promise<string> =>
  h.issuer.mint({ sub: u.sub, email: u.email, azp: 'plan-mcp', sid });

const mcp = (orgId: string, token: string, name = 'claude-ai'): Promise<Response> =>
  fetch(`${base}/api/v1/mcp/${orgId}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name, version: '1' },
      },
    }),
  });

const pat = async (t: Org, u: UserHandle): Promise<string> => {
  const r = await h.api
    .as(u, t.org.id)
    .post<{ token: string }>('mcp-tokens', { name: 'Script', scopes: ['read'], expiresInDays: 30 });
  expect(r.status, r.text).toBe(201);
  return r.body.token;
};
const connections = async (t: Org, u: UserHandle): Promise<McpConnectionDto[]> =>
  (await h.api.as(u, t.org.id).get<{ items: McpConnectionDto[] }>('mcp-connections')).body.items;

describe('tokens of the MCP client', () => {
  it('rejects an access token whose azp is the MCP client on REST routes', async () => {
    const t = await org();
    const token = await appToken(t.owner.user);
    const rest = (path: string) =>
      fetch(`${base}/api/v1/${path}`, {
        headers: { authorization: `Bearer ${token}`, 'x-org-id': t.org.id },
      });
    expect((await rest('projects')).status).toBe(401);
    expect((await rest('me')).status).toBe(401);
    expect((await mcp(t.org.id, token)).status).toBe(200);
  });

  it('refuses a token that names no session: nobody could ever cut it', async () => {
    const t = await org();
    const { sub, email } = t.owner.user;
    const token = await h.issuer.mint({ sub, email, azp: 'plan-mcp', sid: undefined });
    expect((await mcp(t.org.id, token)).status).toBe(401);
  });
});

describe('own connections', () => {
  it('one row per session with the name of the app; cutting one refuses its later tokens only', async () => {
    const t = await org();
    const me = t.owner.user;
    await mcp(t.org.id, await appToken(me, 'laptop'));
    await mcp(t.org.id, await appToken(me, 'laptop')); // refreshed: same session
    await mcp(t.org.id, await appToken(me, 'phone'), 'other-app');
    const rows = await connections(t, me);
    expect(rows.map((r) => r.clientName).sort()).toEqual(['claude-ai', 'other-app']);

    const laptop = rows.find((r) => r.clientName === 'claude-ai')!;
    const api = h.api.as(me, t.org.id);
    expect((await api.post(`mcp-connections/${laptop.id}/revoke`, {})).status).toBe(200);
    expect((await api.post(`mcp-connections/${laptop.id}/revoke`, {})).status).toBe(200);
    const res = await mcp(t.org.id, await appToken(me, 'laptop'));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
    expect(((await res.json()) as { message: string }).message).toContain('disconnected');
    expect((await mcp(t.org.id, await appToken(me, 'phone'))).status).toBe(200);
    expect(await connections(t, me)).toHaveLength(1);
    const audit = await withSystem(
      (tx) => tx.auditLog.count({ where: { operation: 'mcp_connection.revoke' } }),
      { db: h.systemDb, context: { orgId: t.org.id } },
    );
    expect(audit).toBe(1);
  });

  it('a connection is private: nobody else lists or cuts it here, and the same session elsewhere is its own', async () => {
    const t = await org();
    const member = await t.addMember('employee');
    await mcp(t.org.id, await appToken(member.user));
    const [row] = await connections(t, member.user);
    expect(await connections(t, t.owner.user)).toEqual([]);
    const owner = h.api.as(t.owner.user, t.org.id);
    expect((await owner.post(`mcp-connections/${row!.id}/revoke`, {})).status).toBe(404);
  });

  it('hides connections nobody used for 60 days', async () => {
    const t = await org();
    await mcp(t.org.id, await appToken(t.owner.user));
    h.app.get(McpConnectionsService).clock = () => new Date(Date.now() + 61 * 86_400_000);
    expect(await connections(t, t.owner.user)).toEqual([]);
  });
});

describe("a member's AI access", () => {
  it('whoever may suspend the member lists it and cuts one or all; the others may not', async () => {
    const t = await org();
    const member = await t.addMember('employee');
    const peer = await t.addMember('employee');
    await mcp(t.org.id, await appToken(member.user));
    const token = await pat(t, member.user);
    const path = `members/${member.membership.id}/mcp-connections`;
    const owner = h.api.as(t.owner.user, t.org.id);

    const list = await owner.get<{ items: Access[] }>(path);
    expect(list.status, list.text).toBe(200);
    expect(list.body.items.map((i) => [i.kind, i.name])).toEqual([
      ['connection', 'claude-ai'],
      ['token', 'Script'],
    ]);
    expect(list.text).not.toContain('session-1');
    expect(list.text).not.toContain('plan_pat_');

    expect((await h.api.as(peer.user, t.org.id).get(path)).status).toBe(403);
    expect((await h.api.as(peer.user, t.org.id).post(`${path}/revoke`, {})).status).toBe(403);
    const other = await org();
    expect((await h.api.as(other.owner.user, other.org.id).get(path)).status).toBe(404);

    const one = list.body.items.find((i) => i.kind === 'connection')!;
    expect((await owner.post(`${path}/revoke`, { id: one.id })).body).toEqual({ revoked: 1 });
    expect((await owner.post(`${path}/revoke`, { id: one.id })).status).toBe(404);
    expect((await mcp(t.org.id, await appToken(member.user))).status).toBe(401);
    expect((await mcp(t.org.id, token)).status).toBe(200);
    expect((await owner.post(`${path}/revoke`, {})).body).toEqual({ revoked: 1 });
    expect((await mcp(t.org.id, token)).status).toBe(401);
  });

  it('suspension cuts tokens and connections for good: coming back does not bring them back', async () => {
    const t = await org();
    const member = await t.addMember('employee');
    await mcp(t.org.id, await appToken(member.user));
    const token = await pat(t, member.user);
    const owner = h.api.as(t.owner.user, t.org.id);
    const id = member.membership.id;
    expect((await owner.post(`members/${id}/suspend`, {})).status).toBe(200);
    expect((await owner.post(`members/${id}/reactivate`, {})).status).toBe(200);
    expect((await mcp(t.org.id, token)).status).toBe(401);
    expect((await mcp(t.org.id, await appToken(member.user))).status).toBe(401);
    expect((await mcp(t.org.id, await appToken(member.user, 'new-sign-in'))).status).toBe(200);
  });
});

describe('a login disabled at the identity provider', () => {
  it('PAT of a disabled user is refused, and works again once the login is enabled', async () => {
    const t = await org();
    const member = await t.addMember('employee');
    const token = await pat(t, member.user);
    const set = (disabledAt: Date | null) =>
      withSystem((tx) => tx.user.update({ where: { id: member.user.id }, data: { disabledAt } }), {
        db: h.systemDb,
        context: { orgId: t.org.id },
      });
    await set(new Date());
    expect((await mcp(t.org.id, token)).status).toBe(401);
    expect((await mcp(t.org.id, await appToken(member.user))).status).toBe(401);
    await set(null);
    expect((await mcp(t.org.id, token)).status).toBe(200);
  });
});
