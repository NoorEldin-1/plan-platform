import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { withSystem } from '@plan/database';
import type { UserHandle } from '@plan/testing';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { FeatureFlagsService } from '../tenant-settings/feature-flags.service.js';
import { APPROVAL_TTL_MS, McpApprovalsService } from './mcp-approvals.service.js';

// Protected MCP actions (PC-02): the AI app that asks can never be the one that answers. The person decides through the
// app's own API; an approval lets exactly that call through once.

let h: OrgAccessHarness;
let base: string;
let projectId: string;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  base = (await h.app.getUrl()).replace('[::1]', '127.0.0.1');
  await withSystem(
    (tx) =>
      tx.tenantFeatureFlag.create({
        data: { organizationId: A(), key: 'mcp.server', enabled: true },
      }),
    { db: h.systemDb, context: { orgId: A() } },
  );
  h.app.get(FeatureFlagsService).invalidate();
  const project = await owner().post<{ id: string }>('projects', {
    title: 'Approvals project',
    code: `AP${randomUUID().slice(0, 4).toUpperCase()}`,
    ownerMembershipId: h.fx.orgA.memberships.owner.id,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
  });
  expect(project.status, project.text).toBe(201);
  projectId = project.body.id;
});
afterAll(async () => {
  await h?.close();
});
afterEach(() => {
  h.app.get(McpApprovalsService).clock = () => new Date();
});

const A = (): string => h.fx.orgA.id;
const owner = () => h.api.as(h.fx.orgA.users.owner, A());

async function mkTask(title = `Throw-away ${randomUUID().slice(0, 6)}`) {
  const res = await owner().post<{ id: string; version: number }>(`projects/${projectId}/tasks`, {
    title,
  });
  expect(res.status, res.text).toBe(201);
  return { ...res.body, title };
}
const exists = async (id: string) => (await owner().get(`tasks/${id}`)).status === 200;

/** One tool call as an AI app connected by `user`. */
async function call(name: string, args: Record<string, unknown>, user?: UserHandle) {
  const u = user ?? h.fx.orgA.users.owner;
  const token = await h.issuer.mint({ sub: u.sub, email: u.email });
  const client = new Client({ name: 'plan-approvals-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/api/v1/mcp/${A()}`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  const r = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  await client.close();
  const text = r.content[0]!.text;
  const data = r.isError ? null : (JSON.parse(text) as Record<string, unknown>);
  return { error: r.isError ? text : null, text, data };
}
const idIn = (r: { data: Record<string, unknown> | null }): string =>
  new URL(String(r.data!.approveAt)).searchParams.get('approval')!;
const argsOf = (t: { id: string; version: number }) => ({ id: t.id, expectedVersion: t.version });

describe('protected MCP actions', () => {
  it('sensitive tool cannot be confirmed by replaying the token without web approval', async () => {
    const task = await mkTask();
    const first = await call('delete_task', argsOf(task));
    expect(first.data).toMatchObject({
      status: 'approval_required',
      code: 'CONFIRMATION_PENDING',
      expiresInSeconds: APPROVAL_TTL_MS / 1000,
    });
    expect(first.data).not.toHaveProperty('confirmation');
    expect(first.data!.summary).toContain(task.title); // the person sees the record, not only an id
    // whatever the app sends back from the answer, nothing runs
    for (const confirmation of [idIn(first), 'yes', String(first.data!.approveAt)]) {
      const again = await call('delete_task', { ...argsOf(task), confirmation });
      expect(again.data).toMatchObject({ status: 'approval_required' });
      expect(idIn(again)).toBe(idIn(first)); // the same request, not a second one
    }
    expect(await exists(task.id)).toBe(true);
  });

  it('reveal_environment_credential over MCP requires out-of-band approval: the tool does not exist', async () => {
    const r = await call('reveal_environment_credential', {
      id: projectId,
      envId: randomUUID(),
      credId: randomUUID(),
    });
    expect(r.error).toMatch(/^NOT_FOUND/);
  });

  it('an approval lets the exact call through once; the next one asks again', async () => {
    const [one, two] = [await mkTask(), await mkTask()];
    const asked = await call('delete_task', argsOf(one));
    const id = idIn(asked);
    const list = await owner().get<{ items: Record<string, unknown>[] }>('mcp-approvals');
    expect(list.body.items.find((i) => i.id === id)).toMatchObject({
      tool: 'delete_task',
      clientName: 'plan-approvals-test',
      destructive: true,
    });
    const yes = await owner().post(`mcp-approvals/${id}/approve`, {});
    expect(yes.status, yes.text).toBe(200);
    expect((await owner().post(`mcp-approvals/${id}/approve`, {})).status).toBe(409);

    // another task is another call
    expect((await call('delete_task', argsOf(two))).data).toMatchObject({
      status: 'approval_required',
    });
    const done = await call('delete_task', argsOf(one));
    expect(done.error).toBeNull();
    expect(done.data ?? {}).not.toHaveProperty('approveAt');
    expect(await exists(one.id)).toBe(false);
    expect(await exists(two.id)).toBe(true);
    // used up: the same call is a new request
    expect((await call('delete_task', argsOf(one))).data).toMatchObject({
      status: 'approval_required',
    });

    const audited = await withSystem(
      (tx) =>
        tx.auditLog.findMany({ where: { resourceId: id, operation: 'mcp_approval.approve' } }),
      { db: h.systemDb, context: { orgId: A() } },
    );
    expect(audited).toHaveLength(1);
    expect(audited[0]!.channel).not.toBe('mcp');
  });

  it('a rejection holds for the same call for 15 minutes', async () => {
    const task = await mkTask();
    const id = idIn(await call('delete_task', argsOf(task)));
    expect((await owner().post(`mcp-approvals/${id}/reject`, {})).status).toBe(200);
    expect((await call('delete_task', argsOf(task))).error).toMatch(/^REJECTED/);
    h.app.get(McpApprovalsService).clock = () => new Date(Date.now() + APPROVAL_TTL_MS + 1000);
    expect((await call('delete_task', argsOf(task))).data).toMatchObject({
      status: 'approval_required',
    });
    expect(await exists(task.id)).toBe(true);
  });

  it('a request and an approval expire', async () => {
    const task = await mkTask();
    const first = idIn(await call('delete_task', argsOf(task)));
    const service = h.app.get(McpApprovalsService);
    service.clock = () => new Date(Date.now() + APPROVAL_TTL_MS + 1000);
    expect((await owner().post(`mcp-approvals/${first}/approve`, {})).status).toBe(409);
    const second = idIn(await call('delete_task', argsOf(task)));
    expect(second).not.toBe(first);
    expect((await owner().post(`mcp-approvals/${second}/approve`, {})).status).toBe(200);
    service.clock = () => new Date(Date.now() + 2 * APPROVAL_TTL_MS + 2000);
    expect((await call('delete_task', argsOf(task))).data).toMatchObject({
      status: 'approval_required',
    });
    expect(await exists(task.id)).toBe(true);
  });

  it("nobody sees or decides another person's request, the owner included", async () => {
    const task = await mkTask();
    const id = idIn(await call('delete_task', argsOf(task)));
    const other = h.api.as(h.fx.orgA.users.executive, A());
    const seen = await other.get<{ items: { id: string }[] }>('mcp-approvals');
    expect(seen.body.items.map((i) => i.id)).not.toContain(id);
    expect((await other.post(`mcp-approvals/${id}/approve`, {})).status).toBe(404);
    expect((await owner().post(`mcp-approvals/${randomUUID()}/approve`, {})).status).toBe(404);
    expect((await call('delete_task', argsOf(task))).data).toMatchObject({
      status: 'approval_required',
    });
  });

  it('a secret argument is never part of the request', async () => {
    const env = await owner().post<{ id: string }>(`projects/${projectId}/environments`, {
      kind: 'staging',
      label: 'Staging',
      url: 'https://staging.example.test',
    });
    expect(env.status, env.text).toBe(201);
    const secret = 'Made-Up-Value-88!';
    const r = await call('create_environment_credential', {
      id: projectId,
      envId: env.body.id,
      label: 'QA',
      username: 'qa',
      secret,
    });
    expect(r.data).toMatchObject({ status: 'approval_required' });
    expect(r.text).not.toContain(secret);
    expect(r.data!.summary).toContain('secret: [hidden]');
    const rows = await withSystem((tx) => tx.mcpActionApproval.findMany({}), {
      db: h.systemDb,
      context: { orgId: A(), userId: h.fx.orgA.users.owner.id },
    });
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(secret);
  });

  it('archiving a project is protected, its other status changes are only confirmed', async () => {
    const version = (await owner().get<{ version: number }>(`projects/${projectId}`)).body.version;
    const args = { id: projectId, expectedVersion: version };
    expect((await call('transition_project', { ...args, to: 'archived' })).data).toMatchObject({
      status: 'approval_required',
    });
    expect((await call('transition_project', { ...args, to: 'active' })).data).toMatchObject({
      status: 'confirmation_required',
    });
  });
});
