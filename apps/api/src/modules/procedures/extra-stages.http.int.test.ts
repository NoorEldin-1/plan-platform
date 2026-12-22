import 'reflect-metadata';
import { withSystem } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { StageSuggestionsDto } from './extra-stages.service.js';
import type { ProjectProcedureDto } from './stages.service.js';

// Stages a project adds to its own procedure, on the real module stack and a real PostgreSQL. AI is off, so the
// suggestions come from the rules.

let h: OrgAccessHarness;
let project = '';
type Role = keyof OrgAccessHarness['fx']['orgA']['users'];
const as = (role: Role): ActingClient => h.api.as(h.fx.orgA.users[role], h.fx.orgA.id);
const url = (rest = '') => `projects/${project}/procedure${rest}`;

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const list = await as('owner').get<{ items: { id: string; code: string }[] }>(
    'procedure-templates',
  );
  const m = h.fx.orgA.memberships;
  const res = await as('owner').post<{ id: string }>('projects', {
    title: 'Online store',
    objective: 'A store with online payment and a subscription',
    code: 'XTRA1',
    ownerMembershipId: m.project_manager.id,
    startDate: '2026-12-21',
    targetDate: '2027-04-30',
    procedure: {
      templateId: list.body.items.find((t) => t.code === 'T2')!.id,
      chosenReason: 'A web store',
      roles: [{ role: 'project_owner', membershipId: m.project_manager.id }],
    },
  });
  expect(res.status, res.text).toBe(201);
  project = res.body.id;
});
afterAll(async () => {
  await h?.close();
});

const state = async (): Promise<ProjectProcedureDto> => {
  const res = await as('owner').get<ProjectProcedureDto>(url());
  expect(res.status, res.text).toBe(200);
  return res.body;
};
const stages = (s: ProjectProcedureDto) => s.stages.filter((x) => x.kind === 'stage');

describe('extra stages', () => {
  it('a suggestion follows the project details and changes nothing', async () => {
    const before = await state();
    const res = await as('owner').post<StageSuggestionsDto>(url('/stage-suggestions'), {
      locale: 'en',
    });
    expect(res.status, res.text).toBeLessThan(300);
    expect(res.body.source).toBe('rules');
    expect(res.body.items.map((i) => i.name)).toContain('Payment setup and testing');
    expect((await state()).stages.map((s) => s.code)).toEqual(before.stages.map((s) => s.code));
  });

  it('added stages take their place, their weight comes from the build, and their tasks are created', async () => {
    const before = await state();
    const stage = (name: string, afterCode: string, tasks: string[] = []) => ({
      name,
      nameAr: name,
      afterCode,
      ownerRole: 'tech_lead',
      criteria: [{ text: 'Done', textAr: 'تم' }],
      outputs: [],
      tasks,
    });
    const res = await as('owner').post<ProjectProcedureDto>(url('/stages'), {
      stages: [
        stage('Payment setup', 'S7', ['Open the account', 'Test a refund']),
        stage('Data migration', 'S7'),
        stage('Field research', 'S1'),
      ],
      reason: 'The store needs them',
    });
    expect(res.status, res.text).toBeLessThan(300);
    const after = await state();
    const codes = after.stages.map((s) => s.code);
    const at = codes.indexOf('S7');
    expect(codes.slice(at, at + 3)).toEqual(['S7', 'X1', 'X2']);
    expect(codes[codes.indexOf('S1') + 1]).toBe('X3');
    expect(stages(after).reduce((n, s) => n + s.weight, 0)).toBe(100);
    expect(stages(after)).toHaveLength(stages(before).length + 3);
    // The first phase is open from the start; the build phase waits for its gate.
    const status = (code: string) => after.stages.find((s) => s.code === code)!.status;
    expect(status('X3')).toBe('open');
    expect(status('X1')).toBe('locked');
    expect(after.tailoring.length).toBe(before.tailoring.length + 3);
    const tasks = await withSystem(
      (tx) => tx.task.findMany({ where: { projectId: project, stageCode: 'X1' } }),
      { db: h.systemDb, context: { orgId: h.fx.orgA.id } },
    );
    expect(tasks.map((t) => t.title).sort()).toEqual(['Open the account', 'Test a refund']);
  });

  it('someone who does not manage the procedure cannot add a stage', async () => {
    const res = await as('employee').post(url('/stages'), {
      stages: [
        {
          name: 'Mine',
          nameAr: 'لي',
          afterCode: 'S1',
          criteria: [{ text: 'Done', textAr: 'تم' }],
        },
      ],
    });
    expect([403, 404]).toContain(res.status);
  });
});
