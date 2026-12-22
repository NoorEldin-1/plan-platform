import 'reflect-metadata';
import { withSystem } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';

// Delivery procedure (v1.2), task 4: creating a project from a procedure (roles, tailoring, version lock, atomicity).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface Template {
  id: string;
  code: string;
  latestVersion: number;
  latestVersionId: string;
  definition: { stages: { code: string; weight: number }[] };
}
interface ErrBody {
  error: { code: string };
}

const ownerA = (): ActingClient => h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
const sys = <T>(fn: Parameters<typeof withSystem<T>>[0]) =>
  withSystem(fn, { db: h.systemDb, context: { orgId: h.fx.orgA.id } });

let seq = 0;
const code = (): string =>
  `P${String(++seq).padStart(3, '0')}${Math.floor(Math.random() * 9)}`.slice(0, 6);

async function template(c: string): Promise<Template> {
  const res = await ownerA().get<{ items: Template[] }>('procedure-templates');
  expect(res.status, res.text).toBe(200);
  return res.body.items.find((t) => t.code === c)!;
}

function body(procedure: Record<string, unknown>, over: Record<string, unknown> = {}) {
  return {
    title: 'Support agent',
    code: code(),
    ownerMembershipId: h.fx.orgA.memberships.project_manager.id,
    startDate: '2026-12-21',
    targetDate: '2027-04-30',
    procedure,
    ...over,
  };
}

async function stagesOf(projectId: string) {
  return sys((tx) =>
    tx.projectStage.findMany({ where: { projectId }, orderBy: { position: 'asc' } }),
  );
}

describe('create a project with a procedure', () => {
  it('T1: four phases, 14 stages + 3 gates, phase 1 open, role holders assigned, version locked', async () => {
    const t1 = await template('T1');
    const res = await ownerA().post<{ id: string }>(
      'projects',
      body({
        templateId: t1.id,
        chosenReason: 'An AI agent with two integrations',
        roles: [
          { role: 'project_owner', membershipId: h.fx.orgA.memberships.project_manager.id },
          { role: 'tech_lead', membershipId: h.fx.orgA.memberships.team_lead.id },
          { role: 'qa', membershipId: h.fx.orgA.memberships.employee.id },
        ],
      }),
    );
    expect(res.status, res.text).toBe(201);
    const id = res.body.id;
    const phases = await sys((tx) => tx.projectPhase.findMany({ where: { projectId: id } }));
    expect(phases).toHaveLength(4);
    const stages = await stagesOf(id);
    expect(stages.map((s) => s.code)).toEqual([
      'S1',
      'S2',
      'G1',
      'S3',
      'S4',
      'S5',
      'G2',
      'S6',
      'S7',
      'S8',
      'S9',
      'C1',
      'S10',
      'G3',
      'M1',
      'S11',
      'S12',
    ]);
    expect(stages.filter((s) => s.kind === 'gate')).toHaveLength(3);
    const status = Object.fromEntries(stages.map((s) => [s.code, s.status]));
    expect(status.S1).toBe('open');
    expect(status.S2).toBe('open');
    expect(
      stages.filter((s) => !['S1', 'S2'].includes(s.code)).every((s) => s.status === 'locked'),
    ).toBe(true);
    const by = Object.fromEntries(stages.map((s) => [s.code, s]));
    expect(by.S1!.assigneeMembershipId).toBe(h.fx.orgA.memberships.project_manager.id);
    expect(by.S3!.assigneeMembershipId).toBe(h.fx.orgA.memberships.team_lead.id);
    expect(by.S5!.assigneeMembershipId).toBe(h.fx.orgA.memberships.employee.id);
    expect(by.S7!.weight).toBe(26);
    const project = await sys((tx) => tx.project.findFirstOrThrow({ where: { id } }));
    expect(project.procedureTemplateVersionId).toBe(t1.latestVersionId);
    expect(project.procedurePrimaryCode).toBe('T1');
    const roles = await sys((tx) => tx.projectRole.findMany({ where: { projectId: id } }));
    expect(roles.map((r) => r.role).sort()).toEqual(['project_owner', 'qa', 'tech_lead']);
    const criteria = await sys((tx) => tx.stageCriterion.count({ where: { stageId: by.S1!.id } }));
    expect(criteria).toBeGreaterThan(0);
    const members = await sys((tx) =>
      tx.projectMember.findMany({ where: { projectId: id }, select: { membershipId: true } }),
    );
    expect(members.map((m) => m.membershipId)).toEqual(
      expect.arrayContaining([
        h.fx.orgA.memberships.team_lead.id,
        h.fx.orgA.memberships.employee.id,
      ]),
    );
  });

  it('merge S4 into S3 with a reason: S4 merged with weight 0, S7 gets 33, logged', async () => {
    const t1 = await template('T1');
    const res = await ownerA().post<{ id: string }>(
      'projects',
      body({
        templateId: t1.id,
        chosenReason: 'Small site',
        tailoring: [
          { action: { kind: 'merge', from: 'S4', to: 'S3' }, reason: 'Small admin page only' },
        ],
      }),
    );
    expect(res.status, res.text).toBe(201);
    const by = Object.fromEntries((await stagesOf(res.body.id)).map((s) => [s.code, s]));
    expect(by.S4!.status).toBe('merged');
    expect(by.S4!.weight).toBe(0);
    expect(by.S4!.mergedIntoCode).toBe('S3');
    expect(by.S7!.weight).toBe(33);
    // Nobody was named: the person creating the project owns it, and C1 waits for its own role.
    expect(by.S1!.assigneeMembershipId).toBe(h.fx.orgA.memberships.owner.id);
    expect(by.C1!).toMatchObject({ ownerRole: 'checklist', assigneeMembershipId: null });
    const log = await sys((tx) => tx.tailoringLog.findMany({ where: { projectId: res.body.id } }));
    expect(log).toHaveLength(1);
    expect(log[0]!.action).toBe('merge');
    expect(log[0]!.reason).toBe('Small admin page only');
  });

  it('merging S8 is refused with STAGE_REQUIRED', async () => {
    const t1 = await template('T1');
    const res = await ownerA().post(
      'projects',
      body({
        templateId: t1.id,
        chosenReason: 'x reason',
        tailoring: [{ action: { kind: 'merge', from: 'S8', to: 'S3' }, reason: 'Skip QA' }],
      }),
    );
    expect(res.status, res.text).toBe(422);
    expect((res.body as ErrBody).error.code).toBe('STAGE_REQUIRED');
  });

  it('a tailoring action without a reason is a validation error (422)', async () => {
    const t1 = await template('T1');
    const res = await ownerA().post(
      'projects',
      body({
        templateId: t1.id,
        chosenReason: 'x reason',
        tailoring: [{ action: { kind: 'merge', from: 'S4', to: 'S3' } }],
      }),
    );
    expect(res.status).toBe(422);
  });

  it('publishing a new template version leaves the project on its version', async () => {
    const t2 = await template('T2');
    const copy = await ownerA().post<Template>(`procedure-templates/${t2.id}/copy`, {});
    expect(copy.status, copy.text).toBe(201);
    const created = await ownerA().post<{ id: string }>(
      'projects',
      body({ templateId: copy.body.id, chosenReason: 'Website project' }),
    );
    expect(created.status, created.text).toBe(201);
    const def = structuredClone(copy.body.definition);
    def.stages.find((s) => s.code === 'S1')!.weight = 7;
    def.stages.find((s) => s.code === 'S2')!.weight = 5;
    await ownerA().put(`procedure-templates/${copy.body.id}/draft`, { definition: def });
    const pub = await ownerA().post<Template>(`procedure-templates/${copy.body.id}/publish`, {});
    expect(pub.body.latestVersion).toBe(2);
    const project = await sys((tx) =>
      tx.project.findFirstOrThrow({ where: { id: created.body.id } }),
    );
    expect(project.procedureTemplateVersionId).toBe(copy.body.latestVersionId);
    const s1 = (await stagesOf(created.body.id)).find((s) => s.code === 'S1')!;
    expect(s1.weight).toBe(6);
  });

  it('a project without a procedure is created exactly as before', async () => {
    const res = await ownerA().post<{ id: string }>('projects', {
      title: 'Plain project',
      code: code(),
      ownerMembershipId: h.fx.orgA.memberships.project_manager.id,
      startDate: '2026-12-21',
      targetDate: '2027-04-30',
    });
    expect(res.status, res.text).toBe(201);
    expect(await stagesOf(res.body.id)).toEqual([]);
    const project = await sys((tx) => tx.project.findFirstOrThrow({ where: { id: res.body.id } }));
    expect(project.procedureTemplateVersionId).toBeNull();
  });

  it('creation is atomic: a failure while laying out the procedure leaves no project', async () => {
    const t1 = await template('T1');
    const c = code();
    const res = await ownerA().post(
      'projects',
      body(
        {
          templateId: t1.id,
          chosenReason: 'Atomic check',
          // a member of ANOTHER organization: refused after the project row was inserted
          roles: [{ role: 'qa', membershipId: h.fx.orgB.memberships.employee.id }],
        },
        { code: c },
      ),
    );
    expect(res.status, res.text).toBe(404);
    const rows = await sys((tx) => tx.project.findMany({ where: { code: c } }));
    expect(rows).toEqual([]);
  });

  it('a procedure cannot be combined with a project template or own phases', async () => {
    const t1 = await template('T1');
    const res = await ownerA().post(
      'projects',
      body({ templateId: t1.id, chosenReason: 'x reason' }, { phases: [{ name: 'Own phase' }] }),
    );
    expect(res.status).toBe(422);
  });
});
