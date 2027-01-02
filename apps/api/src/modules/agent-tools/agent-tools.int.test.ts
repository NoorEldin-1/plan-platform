import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit } from '../sprints/planning.test-support.js';
import { ToolRunner } from './tool-runner.js';

// Task M1: registry tools run the real services with the user's own Actor; the audit row records the channel.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const runner = (): ToolRunner => h.app.get(ToolRunner);
const actorOf = (role: keyof OrgAccessHarness['fx']['orgA']['users'], o = h.fx.orgA) =>
  h.actor(o.id, o.users[role]);

describe('ToolRunner against the real stack', () => {
  it('create_task through MCP writes the task and an audit row with channel and client name', async () => {
    const project = await k.mkProject();
    const actor = await actorOf('project_manager');
    const res = await runner().run(
      actor,
      'create_task',
      { projectId: project.id, title: 'Made by Claude' },
      { channel: 'mcp', clientName: 'claude-ai' },
    );
    expect(res.ok, JSON.stringify(res)).toBe(true);
    const created = (res as { data: { id: string; title: string } }).data;
    expect(created.title).toBe('Made by Claude');
    const rows = (await k.audit(h.fx.orgA.id, 'task.create')).filter(
      (r) => r.resourceId === created.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: 'mcp', clientName: 'claude-ai' });
  });

  it('a change through the UI still records channel ui', async () => {
    const project = await k.mkProject();
    const t = await k.mkTask(project.id);
    const rows = (await k.audit(h.fx.orgA.id, 'task.create')).filter((r) => r.resourceId === t.id);
    expect(rows[0]).toMatchObject({ channel: 'ui', clientName: null });
  });

  it('the assistant channel is recorded, without a client name', async () => {
    const project = await k.mkProject();
    const res = await runner().run(
      await actorOf('project_manager'),
      'create_task',
      { projectId: project.id, title: 'Made by the assistant' },
      { channel: 'assistant', clientName: 'ignored' },
    );
    const id = (res as { data: { id: string } }).data.id;
    const rows = (await k.audit(h.fx.orgA.id, 'task.create')).filter((r) => r.resourceId === id);
    expect(rows[0]).toMatchObject({ channel: 'assistant', clientName: null });
  });

  it('get_task of another organization is NOT_FOUND', async () => {
    const project = await k.mkProject();
    const t = await k.mkTask(project.id);
    const res = await runner().run(
      await actorOf('owner', h.fx.orgB),
      'get_task',
      { id: t.id },
      { channel: 'mcp' },
    );
    expect(res).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('an executive (read-only on tasks) cannot create a task (FORBIDDEN) and the denial is audited', async () => {
    const project = await k.mkProject();
    const before = (await k.audit(h.fx.orgA.id, 'tool.call')).length;
    const res = await runner().run(
      await actorOf('executive'),
      'create_task',
      { projectId: project.id, title: 'Nope' },
      { channel: 'mcp', clientName: 'test' },
    );
    expect(res).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const rows = await k.audit(h.fx.orgA.id, 'tool.call');
    expect(rows.length).toBe(before + 1);
    expect(rows.at(-1)).toMatchObject({ outcome: 'denied', channel: 'mcp' });
  });

  it('list() offers write tools to a project manager but not to an executive', async () => {
    const pm = (await runner().list(await actorOf('project_manager'), 'mcp')).map((t) => t.name);
    const exec = (await runner().list(await actorOf('executive'), 'mcp')).map((t) => t.name);
    expect(pm).toEqual(expect.arrayContaining(['create_task', 'get_task', 'whoami']));
    expect(exec).toEqual(expect.arrayContaining(['get_task', 'whoami']));
    expect(exec).not.toContain('create_task');
  });

  it('whoami returns the user, organization and membership', async () => {
    const res = await runner().run(await actorOf('employee'), 'whoami', {}, { channel: 'mcp' });
    expect(res).toMatchObject({
      ok: true,
      data: {
        user: { id: h.fx.orgA.users.employee.id },
        organization: { id: h.fx.orgA.id },
        membershipId: h.fx.orgA.memberships.employee.id,
      },
    });
  });

  it('buildActorForMembership builds the same Actor as the request path', async () => {
    const a = await h.memberships.buildActorForMembership(
      h.fx.orgA.users.employee.id,
      h.fx.orgA.id,
    );
    const b = await actorOf('employee');
    expect(a.membershipId).toBe(b.membershipId);
    expect(a.principal).toEqual(b.principal);
  });
});
