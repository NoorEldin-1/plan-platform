import 'reflect-metadata';
import { withSystem } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { ChangeRequestDto } from '../change-requests/index.js';
import type { ProjectProcedureDto, StageDto } from './stages.service.js';
import type { TailoringRequestDto } from './tailoring.service.js';

// Delivery procedure (v1.2), task 7: tailoring after creation goes through a change request and changes the
// procedure only when that change request is approved, on the real module stack and a real PostgreSQL.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const res = await owner().post('approvals/templates', {
    key: 'change-request',
    name: 'Change request',
    resourceType: 'change_request',
    definition: {
      exceptionOwner: { type: 'person', membershipId: h.fx.orgA.memberships.owner.id },
      steps: [
        { key: 'review', name: 'Review', approvers: [{ type: 'role', roleKey: 'executive' }] },
      ],
    },
  });
  expect(res.status, res.text).toBe(201);
});
afterAll(async () => {
  await h?.close();
});

interface ErrBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

type Role = keyof OrgAccessHarness['fx']['orgA']['users'];
const as = (role: Role): ActingClient => h.api.as(h.fx.orgA.users[role], h.fx.orgA.id);
const owner = (): ActingClient => as('owner');
const sys = <T>(fn: Parameters<typeof withSystem<T>>[0]) =>
  withSystem(fn, { db: h.systemDb, context: { orgId: h.fx.orgA.id } });

let seq = 0;
const code = (): string => `TL${String(++seq).padStart(3, '0')}${Math.floor(Math.random() * 9)}`;

async function mkProject(): Promise<string> {
  const list = await owner().get<{ items: { id: string; code: string }[] }>('procedure-templates');
  expect(list.status, list.text).toBe(200);
  const t1 = list.body.items.find((t) => t.code === 'T1')!;
  const m = h.fx.orgA.memberships;
  const res = await owner().post<{ id: string }>('projects', {
    title: 'Internal tool',
    code: code(),
    ownerMembershipId: m.project_manager.id,
    startDate: '2026-12-21',
    targetDate: '2027-04-30',
    procedure: {
      templateId: t1.id,
      chosenReason: 'An internal agent for the support team',
      roles: [
        { role: 'project_owner', membershipId: m.project_manager.id },
        { role: 'management', membershipId: m.department_manager.id },
      ],
    },
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}

const url = (p: string, rest = '') => `projects/${p}/procedure${rest}`;
async function state(p: string): Promise<ProjectProcedureDto> {
  const res = await owner().get<ProjectProcedureDto>(url(p));
  expect(res.status, res.text).toBe(200);
  return res.body;
}
const stage = (s: ProjectProcedureDto, c: string): StageDto => s.stages.find((x) => x.code === c)!;
const merge = (from: string, to: string) => ({
  actions: [{ kind: 'merge', from, to }],
  reason: 'Internal project: the internal demo replaces the launch stage',
});

describe('tailoring after creation', () => {
  it('a merge request creates a pending change request and leaves the stages unchanged until it is approved', async () => {
    const p = await mkProject();
    const before = await state(p);
    const s10 = stage(before, 'S10');
    const s7 = stage(before, 'S7');

    const req = await owner().post<TailoringRequestDto>(
      url(p, '/tailoring'),
      merge('S10', 'internal_demo'),
    );
    expect(req.status, req.text).toBe(201);
    expect(req.body.status).toBe('pending');

    const cr = await owner().get<ChangeRequestDto>(`change-requests/${req.body.changeRequestId}`);
    expect(cr.status, cr.text).toBe(200);
    expect(cr.body.kind).toBe('procedure_tailoring');
    expect(cr.body.status).toBe('pending');
    expect(cr.body.payload).toMatchObject({ actions: [{ from: 'S10', to: 'internal_demo' }] });

    const pending = await state(p);
    expect(stage(pending, 'S10').status).toBe(s10.status);
    expect(stage(pending, 'S10').weight).toBe(s10.weight);
    expect(stage(pending, 'S7').weight).toBe(s7.weight);
    expect(pending.tailoring).toHaveLength(before.tailoring.length);

    // The organization's change-request template routes it to the executives.
    const request = await sys((tx) =>
      tx.approvalRequest.findFirstOrThrow({
        where: { resourceType: 'change_request', resourceId: req.body.changeRequestId },
      }),
    );
    // The approver's inbox names it: the project, then the merge, in both languages (never the raw id).
    const inbox = await as('executive').get<{
      items: { request: { id: string; subject: unknown } }[];
    }>('approvals/inbox?resourceType=change_request');
    expect(inbox.status, inbox.text).toBe(200);
    expect(inbox.body.items.find((i) => i.request.id === request.id)?.request.subject).toEqual({
      title: 'Internal tool',
      titleAr: 'Internal tool',
      detail: 'Tailoring request · merge S10 into an internal demo',
      detailAr: 'طلب تكييف · دمج S10 في عرض داخلي',
      link: `/projects/${p}/procedure`,
    });

    const decided = await as('executive').post(`approvals/requests/${request.id}/decisions`, {
      decision: 'approve',
      resourceRevision: request.resourceRevision,
    });
    expect(decided.status, decided.text).toBe(200);

    const after = await state(p);
    expect(stage(after, 'S10').status).toBe('merged');
    expect(stage(after, 'S10').mergedIntoCode).toBe('internal_demo');
    expect(stage(after, 'S10').weight).toBe(0);
    expect(stage(after, 'S7').weight).toBe(s7.weight + s10.weight);
    expect(after.stages.filter((s) => s.kind === 'stage').reduce((n, s) => n + s.weight, 0)).toBe(
      100,
    );
    const log = await sys((tx) =>
      tx.tailoringLog.findMany({
        where: { projectId: p, changeRequestId: req.body.changeRequestId },
      }),
    );
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      action: 'merge',
      payload: { from: 'S10', to: 'internal_demo' },
    });
    const crAfter = await owner().get<ChangeRequestDto>(
      `change-requests/${req.body.changeRequestId}`,
    );
    expect(crAfter.body.status).toBe('approved');
  });

  it('a rejected tailoring change request changes nothing', async () => {
    const p = await mkProject();
    const req = await owner().post<TailoringRequestDto>(
      url(p, '/tailoring'),
      merge('S10', 'internal_demo'),
    );
    expect(req.status, req.text).toBe(201);
    const request = await sys((tx) =>
      tx.approvalRequest.findFirstOrThrow({
        where: { resourceType: 'change_request', resourceId: req.body.changeRequestId },
      }),
    );
    const decided = await as('executive').post(`approvals/requests/${request.id}/decisions`, {
      decision: 'reject',
      resourceRevision: request.resourceRevision,
      reason: 'Keep the launch stage',
    });
    expect(decided.status, decided.text).toBe(200);
    const after = await state(p);
    expect(stage(after, 'S10').status).not.toBe('merged');
    expect(after.tailoring.filter((t) => t.action === 'merge')).toHaveLength(0);
  });

  it('a request on a required stage (S11) is refused at request time with 422 STAGE_REQUIRED', async () => {
    const p = await mkProject();
    const res = await owner().post<ErrBody>(url(p, '/tailoring'), merge('S11', 'internal_demo'));
    expect(res.status, res.text).toBe(422);
    expect(res.body.error.code).toBe('STAGE_REQUIRED');
    const crs = await sys((tx) => tx.changeRequest.count({ where: { projectId: p } }));
    expect(crs).toBe(0);
  });

  it('a merge the procedure does not allow is refused with 422 TAILORING_INVALID', async () => {
    const p = await mkProject();
    const res = await owner().post<ErrBody>(url(p, '/tailoring'), merge('S10', 'S3'));
    expect(res.status, res.text).toBe(422);
    expect(res.body.error.code).toBe('TAILORING_INVALID');
  });

  it('a request on a stage already done is refused with 422 STAGE_DONE', async () => {
    const p = await mkProject();
    await sys((tx) =>
      tx.projectStage.updateMany({
        where: { projectId: p, code: 'S10' },
        data: { status: 'done' },
      }),
    );
    const res = await owner().post<ErrBody>(url(p, '/tailoring'), merge('S10', 'internal_demo'));
    expect(res.status, res.text).toBe(422);
    expect(res.body.error.code).toBe('STAGE_DONE');
    expect(res.body.error.details?.code).toBe('S10');
  });

  it('only management may request tailoring; an invalid body is 422', async () => {
    const p = await mkProject();
    const employee = await as('employee').post<ErrBody>(
      url(p, '/tailoring'),
      merge('S10', 'internal_demo'),
    );
    expect([403, 404]).toContain(employee.status);
    // The management role holder may request it without project.update.
    const manager = await as('department_manager').post<TailoringRequestDto>(
      url(p, '/tailoring'),
      merge('S10', 'internal_demo'),
    );
    expect(manager.status, manager.text).toBe(201);
    const bad = await owner().post<ErrBody>(url(p, '/tailoring'), { actions: [], reason: 'x' });
    expect(bad.status, bad.text).toBe(422);
  });
});
