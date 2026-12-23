import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit } from '../sprints/planning.test-support.js';
import { ToolRunner } from './tool-runner.js';
import type { ToolResult } from './tool.types.js';

// M3 PR B: the insight and organization tools run the real services with the user's own Actor. Per module: one happy
// path through ToolRunner.run and one FORBIDDEN case (a member without the route's permission).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
type Role = keyof OrgAccessHarness['fx']['orgA']['users'];

async function call(
  role: Role,
  tool: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult> {
  const o = h.fx.orgA;
  const actor = await h.actor(o.id, o.users[role]);
  return h.app.get(ToolRunner).run(actor, tool, args, { channel: 'mcp', clientName: 'test' });
}
async function ok(role: Role, tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const res = await call(role, tool, args);
  expect(res.ok, `${tool}: ${JSON.stringify(res)}`).toBe(true);
  return (res as { data: unknown }).data;
}
async function forbidden(
  role: Role,
  tool: string,
  args: Record<string, unknown> = {},
): Promise<void> {
  const res = await call(role, tool, args);
  expect(res, tool).toMatchObject({ ok: false, code: 'FORBIDDEN' });
}

describe('insight tools', () => {
  it('knowledge: create a folder; an employee cannot read the knowledge base', async () => {
    const folder = (await ok('owner', 'create_knowledge_folder', { name: 'MCP docs' })) as {
      id: string;
      name: string;
    };
    expect(folder.name).toBe('MCP docs');
    await forbidden('employee', 'list_knowledge_folders');
  });

  it('goals: create an objective; an employee cannot list goals', async () => {
    const objective = (await ok('owner', 'create_objective', {
      title: 'Ship MCP',
      periodStart: '2026-01-01',
      periodEnd: '2026-03-31',
    })) as { id: string };
    const read = (await ok('executive', 'get_objective', { id: objective.id })) as { id: string };
    expect(read.id).toBe(objective.id);
    await forbidden('employee', 'list_objectives');
  });

  it('reports: list report types; an employee cannot run a report', async () => {
    const types = (await ok('executive', 'list_report_types')) as { items: unknown[] };
    expect(types.items.length).toBeGreaterThan(0);
    await forbidden('employee', 'run_report', { type: 'tasks' });
  });

  it('dashboards: the executive dashboard; an employee cannot open it', async () => {
    await ok('executive', 'get_executive_dashboard');
    await forbidden('employee', 'get_dashboard_drilldown', { metric: 'overdue-tasks' });
  });

  it('project-health: read the health; an employee cannot override it', async () => {
    const project = await k.mkProject();
    await ok('owner', 'get_project_health', { projectId: project.id });
    await forbidden('employee', 'set_project_health_override', {
      projectId: project.id,
      value: 'at_risk',
      reason: 'Because',
      expectedVersion: 1,
    });
  });

  it('capacity: list work schedules; a client cannot see workload', async () => {
    await ok('owner', 'list_work_schedules');
    await forbidden('client', 'get_workload');
  });

  it('automation: list workflows; an employee cannot', async () => {
    await ok('owner', 'list_automation_workflows');
    await forbidden('employee', 'list_automation_workflows');
  });

  it('notifications: the user reads their own; only administrators see deliveries', async () => {
    await ok('employee', 'list_notifications');
    await ok('employee', 'count_unread_notifications');
    await ok('employee', 'get_push_notifications');
    await ok('employee', 'stop_push_notifications');
    await forbidden('employee', 'list_notification_deliveries');
  });

  it('saved-views: list the views of a project; a client cannot save one', async () => {
    const project = await k.mkProject();
    await ok('owner', 'list_saved_views', { projectId: project.id });
    await forbidden('client', 'create_saved_view', {
      projectId: project.id,
      name: 'Mine',
      filters: {},
    });
  });
});

describe('organization tools', () => {
  it('members: list members; an employee cannot', async () => {
    await ok('owner', 'list_members');
    await forbidden('employee', 'list_members');
  });

  it('invitations: list invitations (orgId defaults to the current one); an employee may not invite', async () => {
    const page = (await ok('owner', 'list_invitations')) as { items: unknown[] };
    expect(Array.isArray(page.items)).toBe(true);
    await forbidden('employee', 'list_invitations');
  });

  it('roles: list roles; an employee cannot create one', async () => {
    const roles = (await ok('owner', 'list_roles')) as { items: unknown[] };
    expect(roles.items.length).toBeGreaterThan(0);
    await forbidden('employee', 'create_role', { name: 'Nope', permissions: ['task.read'] });
  });

  it('teams: list teams; an employee cannot create one', async () => {
    await ok('owner', 'list_teams');
    await forbidden('employee', 'create_team', { name: 'Nope' });
  });

  it('departments: list departments; an employee cannot create one', async () => {
    await ok('owner', 'list_departments');
    await forbidden('employee', 'create_department', { name: 'Nope' });
  });

  it('tenant-settings: everyone reads the feature flags; only admins read the settings', async () => {
    await ok('employee', 'get_feature_flags');
    await ok('owner', 'get_organization_settings');
    await forbidden('employee', 'get_organization_settings');
  });

  it('legal-holds: place a project hold from flat arguments; an executive cannot list holds', async () => {
    const project = await k.mkProject();
    const hold = (await ok('owner', 'place_legal_hold', {
      scope: 'project',
      projectId: project.id,
      reason: 'Litigation',
    })) as { id: string };
    expect(hold.id).toBeTruthy();
    await forbidden('executive', 'list_legal_holds');
  });

  it('audit: list the log with a from time (string input); an employee cannot', async () => {
    const page = (await ok('owner', 'list_audit_logs', {
      from: '2020-01-01T00:00:00Z',
      limit: 5,
    })) as { items: unknown[] };
    expect(Array.isArray(page.items)).toBe(true);
    await forbidden('employee', 'list_audit_logs');
  });

  it('organizations: a member reads the organization; an employee cannot edit it', async () => {
    const org = (await ok('employee', 'get_organization', { id: h.fx.orgA.id })) as { id: string };
    expect(org.id).toBe(h.fx.orgA.id);
    await forbidden('employee', 'update_organization', {
      id: h.fx.orgA.id,
      name: 'Renamed',
      expectedUpdatedAt: new Date().toISOString(),
    });
  });

  it('support-access: a member sees whether it is active; only owners list grants', async () => {
    await ok('employee', 'get_active_support_access');
    await ok('owner', 'list_support_access_grants');
    await forbidden('employee', 'list_support_access_grants');
  });
});
