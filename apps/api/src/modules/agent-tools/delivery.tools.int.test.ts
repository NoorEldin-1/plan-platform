import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { Actor } from '../organizations/actor.js';
import { makeKit } from '../sprints/planning.test-support.js';
import { ToolRunner } from './tool-runner.js';

// M3 PR A: the delivery-module tools run the real services through ToolRunner (one happy path and one denial each).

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
/** A member who holds no permission at all (every default role holds `project.read` and `file.read`). */
const noGrants = async (): Promise<Actor> => {
  const a = await actorOf('employee');
  return { ...a, principal: { ...a.principal, grants: [] } };
};
const run = async (actor: Actor, name: string, args: Record<string, unknown>) =>
  runner().run(actor, name, args, { channel: 'mcp', clientName: 'test' });
const expectOk = (res: Awaited<ReturnType<typeof run>>) => {
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return (res as { data: unknown }).data;
};
const FORBIDDEN = { ok: false, code: 'FORBIDDEN' };
const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

describe('delivery tools through ToolRunner', () => {
  it('approvals: list templates; an executive cannot cancel a request', async () => {
    expectOk(await run(await actorOf('owner'), 'list_approval_templates', {}));
    const res = await run(await actorOf('executive'), 'cancel_approval_request', {
      id: randomUUID(),
    });
    expect(res).toMatchObject(FORBIDDEN);
  });

  it('change-requests: list on a project; an executive cannot withdraw one', async () => {
    const project = await k.mkProject();
    expectOk(await run(await actorOf('owner'), 'list_change_requests', { projectId: project.id }));
    const res = await run(await actorOf('executive'), 'withdraw_change_request', {
      id: randomUUID(),
      expectedVersion: 1,
    });
    expect(res).toMatchObject(FORBIDDEN);
  });

  it('procedures: list templates; an executive cannot publish one', async () => {
    expectOk(await run(await actorOf('owner'), 'list_procedure_templates', {}));
    const res = await run(await actorOf('executive'), 'publish_procedure_template', {
      id: randomUUID(),
    });
    expect(res).toMatchObject(FORBIDDEN);
  });

  it('task-templates: list on a project; an executive cannot delete one', async () => {
    const project = await k.mkProject();
    expectOk(await run(await actorOf('owner'), 'list_task_templates', { projectId: project.id }));
    const res = await run(await actorOf('executive'), 'delete_task_template', {
      id: randomUUID(),
      expectedVersion: 1,
    });
    expect(res).toMatchObject(FORBIDDEN);
  });

  it('sprints: create a sprint; an executive cannot start one', async () => {
    const project = await k.mkProject();
    const sprint = expectOk(
      await run(await actorOf('owner'), 'create_sprint', {
        projectId: project.id,
        name: 'Sprint by Claude',
        startDate: '2027-01-04',
        endDate: '2027-01-15',
      }),
    ) as { id: string; name: string };
    expect(sprint.name).toBe('Sprint by Claude');
    const res = await run(await actorOf('executive'), 'start_sprint', {
      id: sprint.id,
      expectedVersion: 1,
    });
    expect(res).toMatchObject(FORBIDDEN);
  });

  it('risks: list on a project; an executive cannot edit a risk', async () => {
    const project = await k.mkProject();
    expectOk(await run(await actorOf('owner'), 'list_risks', { projectId: project.id }));
    const res = await run(await actorOf('executive'), 'update_risk', {
      id: randomUUID(),
      expectedVersion: 1,
    });
    expect(res).toMatchObject(FORBIDDEN);
  });

  it('blockers: list; an executive cannot flag one', async () => {
    expectOk(await run(await actorOf('owner'), 'list_blockers', {}));
    const res = await run(await actorOf('executive'), 'flag_blocker', {
      id: randomUUID(),
      expectedVersion: 1,
      reason: 'Waiting for the client',
      impact: 'high',
    });
    expect(res).toMatchObject(FORBIDDEN);
  });

  it('budgets: read a project budget; a client cannot', async () => {
    const project = await k.mkProject();
    expectOk(await run(await actorOf('owner'), 'get_project_budget', { projectId: project.id }));
    const res = await run(await actorOf('client'), 'get_project_budget', {
      projectId: project.id,
    });
    expect(res).toMatchObject(FORBIDDEN);
  });

  it('time: read the running timer; an executive (no time tracking) cannot', async () => {
    expect((await run(await actorOf('employee'), 'get_running_timer', {})).ok).toBe(true);
    expect(await run(await actorOf('executive'), 'get_running_timer', {})).toMatchObject(FORBIDDEN);
  });

  it('timesheets: read the settings; an executive cannot list "my timesheets"', async () => {
    expectOk(await run(await actorOf('employee'), 'get_timesheet_settings', {}));
    expect(await run(await actorOf('executive'), 'list_my_timesheets', {})).toMatchObject(
      FORBIDDEN,
    );
  });

  it('daily-reports: my report; an employee cannot read the team view', async () => {
    expectOk(await run(await actorOf('employee'), 'get_my_daily_report', {}));
    expect(await run(await actorOf('employee'), 'get_team_daily_reports', {})).toMatchObject(
      FORBIDDEN,
    );
  });

  it('my-work: my projects; an employee (no goal.read) cannot list goals', async () => {
    expectOk(await run(await actorOf('owner'), 'list_my_projects', {}));
    expect(await run(await actorOf('employee'), 'list_my_goals', {})).toMatchObject(FORBIDDEN);
  });

  it('comments: read back a comment; a member without permissions cannot', async () => {
    const project = await k.mkProject();
    const owner = await actorOf('owner');
    const created = expectOk(
      await run(owner, 'add_comment', {
        resourceType: 'project',
        resourceId: project.id,
        body: doc('Hello from Claude'),
      }),
    ) as { id: string };
    const got = expectOk(await run(owner, 'get_comment', { id: created.id })) as { id: string };
    expect(got.id).toBe(created.id);
    expect(await run(await noGrants(), 'get_comment', { id: created.id })).toMatchObject(FORBIDDEN);
  });

  it('files: list the files of a project; a member without permissions cannot', async () => {
    const project = await k.mkProject();
    const args = { resourceType: 'project', resourceId: project.id };
    expectOk(await run(await actorOf('owner'), 'list_files', args));
    expect(await run(await noGrants(), 'list_files', args)).toMatchObject(FORBIDDEN);
  });

  it('activity: project feed; a member without permissions cannot', async () => {
    const project = await k.mkProject();
    expectOk(await run(await actorOf('owner'), 'list_project_activity', { id: project.id }));
    expect(await run(await noGrants(), 'list_project_activity', { id: project.id })).toMatchObject(
      FORBIDDEN,
    );
  });
});
