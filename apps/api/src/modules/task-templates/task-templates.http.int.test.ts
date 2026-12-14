import 'reflect-metadata';
import { withSystem, withTenant } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectUnauthorized,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { TaskTemplateDto, TemplateOccurrenceDto } from './task-templates.service.js';

// Task templates and recurring tasks against the real module stack and PostgreSQL (RLS, triggers, grants).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, audit } = k;
const A = (): string => h.fx.orgA.id;
const pm = () => as('project_manager');
const lead = () => as('team_lead');
const emp = () => as('employee');

const body = (over: Record<string, unknown> = {}) => ({
  name: 'Weekly report',
  blueprint: { title: 'Write the weekly report', priority: 'high', checklist: ['Collect numbers'] },
  ...over,
});

const recurrence = (over: Record<string, unknown> = {}) => ({
  rule: { frequency: 'weekly', weekdays: [1], time: '09:00', startsOn: '2020-01-06' },
  timeZone: 'Africa/Cairo',
  enabled: true,
  ...over,
});

async function mkTemplate(
  projectId: string,
  over: Record<string, unknown> = {},
  api = pm(),
): Promise<TaskTemplateDto> {
  const res = await api.post<TaskTemplateDto>(`projects/${projectId}/task-templates`, body(over));
  expect(res.status, res.text).toBe(201);
  return res.body;
}

describe('401 / 400 / 404', () => {
  it.each([
    ['GET', `projects/${uuid0}/task-templates`],
    ['POST', `projects/${uuid0}/task-templates`],
    ['GET', `task-templates/${uuid0}`],
    ['PATCH', `task-templates/${uuid0}`],
    ['DELETE', `task-templates/${uuid0}?expectedVersion=1`],
    ['POST', `task-templates/${uuid0}/tasks`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api
        .anonymous(A())
        .request(method, path, { body: method === 'GET' || method === 'DELETE' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids 404', async () => {
    const o = as('owner');
    await expectErr(await o.get('projects/nope/task-templates'), 400, 'INVALID_ID');
    await expectErr(await o.get('task-templates/nope'), 400, 'INVALID_ID');
    await expectErr(await o.get(`projects/${uuid0}/task-templates`), 404, 'NOT_FOUND');
    await expectErr(await o.get(`task-templates/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(await o.post(`task-templates/${uuid0}/tasks`, {}), 404, 'NOT_FOUND');
  });
});

describe('permissions', () => {
  it('everyone who can read tasks lists templates; creating needs task.create', async () => {
    const p = await mkProject();
    const t = await mkTemplate(p.id);
    const list = await emp().get<{ items: TaskTemplateDto[] }>(`projects/${p.id}/task-templates`);
    expect(list.status, list.text).toBe(200);
    expect(list.body.items.map((i) => i.id)).toEqual([t.id]);
    expect(list.body.items[0]?.canEdit).toBe(false);
    expectForbidden(await emp().post(`projects/${p.id}/task-templates`, body({ name: 'Other' })));
    expectForbidden(await emp().post(`task-templates/${t.id}/tasks`, {}));
    expectForbidden(await emp().patch(`task-templates/${t.id}`, { expectedVersion: 1, name: 'x' }));
    expectForbidden(await emp().delete(`task-templates/${t.id}?expectedVersion=1`));
  });

  it('only the author or a project manager changes a template', async () => {
    const p = await mkProject();
    const t = await mkTemplate(p.id, {}, lead());
    // the project manager manages the project (project.update) and may change it
    const up = await pm().patch<TaskTemplateDto>(`task-templates/${t.id}`, {
      expectedVersion: 1,
      name: 'Renamed by the PM',
    });
    expect(up.status, up.text).toBe(200);
    const mine = await mkTemplate(p.id, { name: 'PM template' }, pm());
    // the team lead has task.create but neither wrote it nor manages the project
    await expectErr(
      await lead().patch(`task-templates/${mine.id}`, { expectedVersion: 1, name: 'x' }),
      403,
      'FORBIDDEN',
    );
    await expectErr(
      await lead().delete(`task-templates/${mine.id}?expectedVersion=1`),
      403,
      'FORBIDDEN',
    );
  });

  it('assigning people in a template needs task.assign and project membership', async () => {
    const p = await mkProject();
    const stranger = h.fx.orgA.memberships.marketing_manager?.id ?? uuid0;
    await expectErr(
      await pm().post(
        `projects/${p.id}/task-templates`,
        body({ name: 'A', blueprint: { title: 'x', assigneeMembershipIds: [stranger] } }),
      ),
      422,
      'REFERENCE_INVALID',
    );
    const ok = await pm().post<TaskTemplateDto>(
      `projects/${p.id}/task-templates`,
      body({
        name: 'B',
        blueprint: { title: 'x', assigneeMembershipIds: [h.fx.orgA.memberships.employee.id] },
      }),
    );
    expect(ok.status, ok.text).toBe(201);
  });
});

describe('create / update / delete', () => {
  it('creates a template with defaults, rejects a duplicate name and bad bodies', async () => {
    const p = await mkProject();
    const t = await mkTemplate(p.id);
    expect(t).toMatchObject({
      name: 'Weekly report',
      version: 1,
      recurrence: null,
      canEdit: true,
      blueprint: { title: 'Write the weekly report', priority: 'high', status: 'backlog' },
    });
    await expectErr(
      await pm().post(`projects/${p.id}/task-templates`, body({ name: 'WEEKLY report' })),
      409,
      'TASK_TEMPLATE_NAME_TAKEN',
    );
    await expectErr(
      await pm().post(`projects/${p.id}/task-templates`, body({ name: '' })),
      422,
      'VALIDATION_FAILED',
    );
    expect((await audit(A(), 'task_template.create')).some((a) => a.resourceId === t.id)).toBe(
      true,
    );
  });

  it('stores the recurrence rule with its time zone and the next occurrence', async () => {
    const p = await mkProject();
    const t = await mkTemplate(p.id, { recurrence: recurrence() });
    expect(t.recurrence).toMatchObject({
      timeZone: 'Africa/Cairo',
      enabled: true,
      lastGeneratedAt: null,
    });
    expect(new Date(t.recurrence!.nextOccurrenceAt!).getTime()).toBeGreaterThan(Date.now());
    // pausing keeps the rule but drops the next occurrence; clearing forgets it
    const paused = await pm().patch<TaskTemplateDto>(`task-templates/${t.id}`, {
      expectedVersion: 1,
      recurrence: recurrence({ enabled: false }),
    });
    expect(paused.body.recurrence).toMatchObject({ enabled: false, nextOccurrenceAt: null });
    const cleared = await pm().patch<TaskTemplateDto>(`task-templates/${t.id}`, {
      expectedVersion: 2,
      recurrence: null,
    });
    expect(cleared.body.recurrence).toBeNull();
  });

  it('rejects an unknown time zone and a rule that already ended', async () => {
    const p = await mkProject();
    await expectErr(
      await pm().post(
        `projects/${p.id}/task-templates`,
        body({ recurrence: recurrence({ timeZone: 'Mars/Base' }) }),
      ),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await pm().post(
        `projects/${p.id}/task-templates`,
        body({
          recurrence: recurrence({
            rule: {
              frequency: 'daily',
              time: '09:00',
              startsOn: '2020-01-01',
              endsOn: '2020-02-01',
            },
          }),
        }),
      ),
      422,
      'RECURRENCE_NEVER_FIRES',
    );
  });

  it('uses optimistic concurrency and archives on delete', async () => {
    const p = await mkProject();
    const t = await mkTemplate(p.id, { recurrence: recurrence() });
    const up = await pm().patch<TaskTemplateDto>(`task-templates/${t.id}`, {
      expectedVersion: 1,
      blueprint: { title: 'New title' },
    });
    expect(up.status, up.text).toBe(200);
    expect(up.body.version).toBe(2);
    await expectErr(
      await pm().patch(`task-templates/${t.id}`, { expectedVersion: 1, name: 'x' }),
      409,
      'STALE_VERSION',
    );
    await expectErr(
      await pm().delete(`task-templates/${t.id}?expectedVersion=1`),
      409,
      'STALE_VERSION',
    );
    const del = await pm().delete(`task-templates/${t.id}?expectedVersion=2`);
    expect(del.status, del.text).toBe(204);
    await expectErr(await pm().get(`task-templates/${t.id}`), 404, 'NOT_FOUND');
    // the name is free again, and the recurrence stopped
    const row = await withSystem(
      (tx) => tx.taskTemplate.findUniqueOrThrow({ where: { id: t.id } }),
      {
        db: h.systemDb,
        context: { orgId: A() },
      },
    );
    expect(row.recurrenceEnabled).toBe(false);
    expect(row.nextOccurrenceAt).toBeNull();
    await mkTemplate(p.id);
  });

  it('is read-only in an archived project', async () => {
    const p = await mkProject();
    const t = await mkTemplate(p.id);
    await k.archive(p.id);
    await expectErr(
      await pm().post(`projects/${p.id}/task-templates`, body({ name: 'Late' })),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(
      await pm().patch(`task-templates/${t.id}`, { expectedVersion: 1, name: 'x' }),
      409,
      'PROJECT_ARCHIVED',
    );
    const list = await pm().get<{ items: TaskTemplateDto[] }>(`projects/${p.id}/task-templates`);
    expect(list.body.items).toHaveLength(1);
  });
});

describe('creating a task from a template', () => {
  it('applies the blueprint through the normal task rules', async () => {
    const p = await mkProject();
    const t = await mkTemplate(p.id, {
      blueprint: {
        title: 'Review {x}',
        priority: 'urgent',
        status: 'todo',
        estimateMinutes: 90,
        tags: ['ops'],
        checklist: ['One', 'Two'],
        acceptanceCriteria: ['Done well'],
        assigneeMembershipIds: [h.fx.orgA.memberships.employee.id],
        dueOffsetDays: 3,
      },
    });
    const res = await lead().post<{
      id: string;
      title: string;
      status: string;
      priority: string;
      dueDate: string | null;
      tags: string[];
      checklistItems: unknown[];
      assignees: { membershipId: string }[];
      acceptanceCriteria: unknown[];
    }>(`task-templates/${t.id}/tasks`, { title: 'Review the Q1 numbers' });
    expect(res.status, res.text).toBe(201);
    expect(res.body).toMatchObject({
      title: 'Review the Q1 numbers',
      status: 'todo',
      priority: 'urgent',
      tags: ['ops'],
    });
    expect(res.body.checklistItems).toHaveLength(2);
    expect(res.body.acceptanceCriteria).toHaveLength(1);
    expect(res.body.assignees.map((a) => a.membershipId)).toEqual([
      h.fx.orgA.memberships.employee.id,
    ]);
    expect(res.body.dueDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('refuses when the project is archived', async () => {
    const p = await mkProject();
    const t = await mkTemplate(p.id);
    await k.archive(p.id);
    await expectErr(await pm().post(`task-templates/${t.id}/tasks`, {}), 409, 'PROJECT_ARCHIVED');
  });
});

describe('occurrences', () => {
  it('lists what the worker created for a template (read-only history)', async () => {
    const p = await mkProject();
    const t = await mkTemplate(p.id, { recurrence: recurrence() });
    const res = await emp().get<{ items: TemplateOccurrenceDto[] }>(
      `task-templates/${t.id}/occurrences`,
    );
    expect(res.status, res.text).toBe(200);
    expect(res.body.items).toEqual([]);
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[];
  let templateB: TaskTemplateDto;
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const bp = await mkProject({}, orgB);
    const res = await h.api
      .as(orgB.users.owner, orgB.id)
      .post<TaskTemplateDto>(
        `projects/${bp.id}/task-templates`,
        body({ recurrence: recurrence() }),
      );
    expect(res.status, res.text).toBe(201);
    templateB = res.body;
    resources = [
      { name: 'template list', orgId: orgB.id, path: `projects/${bp.id}/task-templates` },
      {
        name: 'template create',
        orgId: orgB.id,
        path: `projects/${bp.id}/task-templates`,
        method: 'POST',
        body: body({ name: 'Other' }),
      },
      { name: 'template read', orgId: orgB.id, path: `task-templates/${templateB.id}` },
      {
        name: 'template update',
        orgId: orgB.id,
        path: `task-templates/${templateB.id}`,
        method: 'PATCH',
        body: { expectedVersion: 1, name: 'x' },
      },
      {
        name: 'template delete',
        orgId: orgB.id,
        path: `task-templates/${templateB.id}?expectedVersion=1`,
        method: 'DELETE',
      },
      {
        name: 'template occurrences',
        orgId: orgB.id,
        path: `task-templates/${templateB.id}/occurrences`,
      },
      {
        name: 'task from template',
        orgId: orgB.id,
        path: `task-templates/${templateB.id}/tasks`,
        method: 'POST',
        body: {},
      },
    ];
  });

  it('org A actors can neither see nor use org B templates', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() }];
    let n = 0;
    for (const c of crossTenantMatrix(resources, owners)) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe(resources.length * 2);
  });

  it('RLS hides the rows from the other tenant, and the grants allow exactly what the API needs', async () => {
    const seen = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => tx.taskTemplate.findMany({ where: { id: templateB.id } }),
      { db: h.db },
    );
    expect(seen).toEqual([]);
    const own = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.taskTemplate.findMany({ where: { id: templateB.id } }),
      { db: h.db },
    );
    expect(own).toHaveLength(1);
    // the application role can read occurrences but never write or delete them
    await expect(
      withTenant(
        h.fx.orgB.id,
        h.fx.orgB.users.owner.id,
        (tx) =>
          tx.taskTemplateOccurrence.create({
            data: {
              organizationId: h.fx.orgB.id,
              templateId: templateB.id,
              occurrenceKey: '2030-01-01',
              scheduledFor: new Date(),
              outcome: 'skipped',
            },
          }),
        { db: h.db },
      ),
    ).rejects.toThrow();
    await expect(
      withTenant(
        h.fx.orgB.id,
        h.fx.orgB.users.owner.id,
        (tx) => tx.taskTemplate.deleteMany({ where: { id: templateB.id } }),
        { db: h.db },
      ),
    ).rejects.toThrow();
  });
});
