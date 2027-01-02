import 'reflect-metadata';
import { withTenant } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectUnauthorized,
  type MatrixResource,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { BudgetDto } from '../budgets/budgets.service.js';
import { BudgetsService } from '../budgets/budgets.service.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { ChangeRequestDto, ChangeRequestListDto } from './change-requests.service.js';
import { ChangeRequestsService } from './change-requests.service.js';
import { ToolRunner } from '../agent-tools/tool-runner.js';

// Task 2.6: change requests decided through the real approval engine, on a real PostgreSQL.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  const owner = h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
  const res = await owner.post('approvals/templates', {
    key: 'change-request',
    name: 'Change request',
    resourceType: 'change_request',
    definition: {
      exceptionOwner: { type: 'person', membershipId: h.fx.orgA.memberships.owner.id },
      steps: [
        { key: 'review', name: 'Review', approvers: [{ type: 'role', roleKey: 'executive' }] },
        {
          key: 'finance',
          name: 'Finance',
          approvers: [{ type: 'role', roleKey: 'owner' }],
          condition: { field: 'costImpact', op: 'gt', value: '10000.00' },
        },
      ],
    },
  });
  expect(res.status, res.text).toBe(201);
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, archive, audit, outbox } = k;
const A = (): string => h.fx.orgA.id;
const pm = () => as('project_manager');
const exec = () => as('executive');

const body = (over: Record<string, unknown> = {}) => ({
  title: 'Add guest checkout',
  description: 'Customers can pay without an account',
  timeImpactDays: 10,
  costImpact: '500.00',
  deliverables: ['Checkout flow', 'Guest session service'],
  ...over,
});

async function mkCr(
  projectId: string,
  over: Record<string, unknown> = {},
): Promise<ChangeRequestDto> {
  const res = await pm().post<ChangeRequestDto>(
    `projects/${projectId}/change-requests`,
    body(over),
  );
  expect(res.status, res.text).toBe(201);
  return res.body;
}
async function submit(cr: { id: string; version: number }) {
  return pm().post<ChangeRequestDto>(`change-requests/${cr.id}/submit`, {
    expectedVersion: cr.version,
  });
}
async function submitted(projectId: string, over: Record<string, unknown> = {}) {
  const cr = await mkCr(projectId, over);
  const res = await submit(cr);
  expect(res.status, res.text).toBe(200);
  expect(res.body.status).toBe('pending');
  return res.body;
}
const decide = (
  api: ReturnType<typeof as>,
  cr: ChangeRequestDto,
  decision: 'approve' | 'reject' | 'request_changes',
  reason?: string,
) =>
  api.post<{ status: string }>(`approvals/requests/${cr.approvalRequestId}/decisions`, {
    decision,
    resourceRevision: cr.revision,
    ...(reason ? { reason } : {}),
  });
const fetchCr = async (id: string): Promise<ChangeRequestDto> =>
  (await pm().get<ChangeRequestDto>(`change-requests/${id}`)).body;
const budgetOf = async (projectId: string) =>
  (await pm().get<BudgetDto>(`projects/${projectId}/budget`)).body;

describe('401 / 400 / 403 / 404', () => {
  it.each([
    ['GET', `projects/${uuid0}/change-requests`],
    ['POST', `projects/${uuid0}/change-requests`],
    ['GET', `change-requests/${uuid0}`],
    ['PATCH', `change-requests/${uuid0}`],
    ['POST', `change-requests/${uuid0}/submit`],
    ['POST', `change-requests/${uuid0}/withdraw`],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api.anonymous(A()).request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400, unknown ids 404', async () => {
    const o = as('owner');
    await expectErr(await o.get('projects/nope/change-requests'), 400, 'INVALID_ID');
    await expectErr(await o.get('change-requests/nope'), 400, 'INVALID_ID');
    await expectErr(
      await o.post('change-requests/nope/submit', { expectedVersion: 1 }),
      400,
      'INVALID_ID',
    );
    await expectErr(await o.get(`projects/${uuid0}/change-requests`), 404, 'NOT_FOUND');
    await expectErr(await o.get(`change-requests/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(
      await o.patch(`change-requests/${uuid0}`, { expectedVersion: 1, title: 'x' }),
      404,
      'NOT_FOUND',
    );
    await expectErr(
      await o.post(`change-requests/${uuid0}/submit`, { expectedVersion: 1 }),
      404,
      'NOT_FOUND',
    );
    await expectErr(
      await o.post(`change-requests/${uuid0}/withdraw`, { expectedVersion: 1 }),
      404,
      'NOT_FOUND',
    );
  });

  it('project readers see requests; only budget managers write', async () => {
    const p = await mkProject({
      members: [
        { membershipId: h.fx.orgA.memberships.employee.id, role: 'contributor' },
        { membershipId: h.fx.orgA.memberships.team_lead.id, role: 'reviewer' },
        { membershipId: h.fx.orgA.memberships.executive.id, role: 'viewer' },
      ],
    });
    const cr = await mkCr(p.id);
    for (const who of ['employee', 'team_lead', 'executive']) {
      const api = as(who);
      const list = await api.get<ChangeRequestListDto>(`projects/${p.id}/change-requests`);
      expect(list.status, `${who}: ${list.text}`).toBe(200);
      expect(list.body.canManage).toBe(false);
      expect((await api.get(`change-requests/${cr.id}`)).status).toBe(200);
      expectForbidden(await api.post(`projects/${p.id}/change-requests`, body()));
      expectForbidden(
        await api.patch(`change-requests/${cr.id}`, { expectedVersion: 1, title: 'x' }),
      );
      expectForbidden(await api.post(`change-requests/${cr.id}/submit`, { expectedVersion: 1 }));
      expectForbidden(await api.post(`change-requests/${cr.id}/withdraw`, { expectedVersion: 1 }));
    }
    expect(
      (await pm().get<ChangeRequestListDto>(`projects/${p.id}/change-requests`)).body.canManage,
    ).toBe(true);
  });
});

describe('drafting', () => {
  it('captures impact on time, cost and deliverables', async () => {
    const p = await mkProject();
    const cr = await mkCr(p.id);
    expect(cr).toMatchObject({
      number: 1,
      code: `${p.code}-CR1`,
      title: 'Add guest checkout',
      timeImpactDays: 10,
      costImpact: '500.00',
      currency: 'EGP',
      deliverables: ['Checkout flow', 'Guest session service'],
      status: 'draft',
      revision: 1,
      approvalRequestId: null,
      version: 1,
      capabilities: { edit: true, submit: true, withdraw: true },
    });
    expect(cr.requestedBy.displayName).not.toBe('');
    expect((await audit(A(), 'change_request.create')).some((a) => a.resourceId === cr.id)).toBe(
      true,
    );
    expect((await mkCr(p.id)).number).toBe(2);
  });

  it('validates the body (422): amounts as exact strings, ranges, blanks', async () => {
    const p = await mkProject();
    for (const over of [
      { title: ' ' },
      { costImpact: '1.005' },
      { costImpact: 500 },
      { costImpact: '1e3' },
      { timeImpactDays: 4000 },
      { timeImpactDays: 1.5 },
      { deliverables: Array.from({ length: 51 }, (_, i) => `d${i}`) },
      { deliverables: [''] },
      { submit: 'yes' },
      { extra: 1 },
    ]) {
      await expectErr(
        await pm().post(`projects/${p.id}/change-requests`, body(over)),
        422,
        'VALIDATION_FAILED',
      );
    }
    expect((await mkCr(p.id, { costImpact: '-250.75', timeImpactDays: -3 })).costImpact).toBe(
      '-250.75',
    );
  });

  it('edits a draft: new revision, optimistic concurrency, audit', async () => {
    const p = await mkProject();
    const cr = await mkCr(p.id);
    const up = await pm().patch<ChangeRequestDto>(`change-requests/${cr.id}`, {
      expectedVersion: 1,
      title: 'Guest checkout v2',
      costImpact: '0.30',
      deliverables: [],
      description: null,
    });
    expect(up.status, up.text).toBe(200);
    expect(up.body).toMatchObject({
      title: 'Guest checkout v2',
      costImpact: '0.30',
      deliverables: [],
      description: null,
      revision: 2,
      version: 2,
    });
    await expectErr(
      await pm().patch(`change-requests/${cr.id}`, { expectedVersion: 1, title: 'x' }),
      409,
      'STALE_VERSION',
    );
    await expectErr(
      await pm().patch(`change-requests/${cr.id}`, { expectedVersion: 2, costImpact: '1.001' }),
      422,
      'VALIDATION_FAILED',
    );
    expect((await audit(A(), 'change_request.update')).some((a) => a.resourceId === cr.id)).toBe(
      true,
    );
  });

  it('lists newest first and refuses writes on an archived project', async () => {
    const p = await mkProject();
    const a = await mkCr(p.id, { title: 'first' });
    const b = await mkCr(p.id, { title: 'second' });
    const list = await pm().get<ChangeRequestListDto>(`projects/${p.id}/change-requests`);
    expect(list.body.items.map((c) => c.id)).toEqual([b.id, a.id]);
    await archive(p.id);
    await expectErr(
      await pm().post(`projects/${p.id}/change-requests`, body()),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(
      await pm().patch(`change-requests/${a.id}`, { expectedVersion: 1, title: 'x' }),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(await submit(a), 409, 'PROJECT_ARCHIVED');
    const after = await pm().get<ChangeRequestListDto>(`projects/${p.id}/change-requests`);
    expect(after.body).toMatchObject({ readOnly: true, canManage: false });
  });
});

describe('submitting to the approval engine', () => {
  it('links an approval request that froze the revision and the exact cost', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id, { costImpact: '1234.56' });
    expect(cr.approvalRequestId).not.toBeNull();
    expect(cr.capabilities).toEqual({ edit: false, submit: false, withdraw: true });
    const req = await exec().get<{
      status: string;
      resourceType: string;
      resourceId: string;
      resourceRevision: number;
      data: Record<string, unknown>;
    }>(`approvals/requests/${cr.approvalRequestId}`);
    expect(req.status, req.text).toBe(200);
    expect(req.body).toMatchObject({
      status: 'pending',
      resourceType: 'change_request',
      resourceId: cr.id,
      resourceRevision: 1,
    });
    expect(req.body.data).toMatchObject({
      costImpact: '1234.56',
      timeImpactDays: 10,
      projectId: p.id,
    });
    expect((await audit(A(), 'change_request.submit')).some((a) => a.resourceId === cr.id)).toBe(
      true,
    );
  });

  it('create with submit:true goes straight to pending', async () => {
    const p = await mkProject();
    const res = await pm().post<ChangeRequestDto>(
      `projects/${p.id}/change-requests`,
      body({ submit: true }),
    );
    expect(res.status, res.text).toBe(201);
    expect(res.body.status).toBe('pending');
    expect(res.body.approvalRequestId).not.toBeNull();
  });

  it('cannot edit or submit again while pending, and stale versions are 409', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id);
    await expectErr(
      await pm().patch(`change-requests/${cr.id}`, { expectedVersion: cr.version, title: 'x' }),
      409,
      'CHANGE_REQUEST_NOT_EDITABLE',
    );
    await expectErr(await submit(cr), 409, 'CHANGE_REQUEST_NOT_SUBMITTABLE');
    const fresh = await mkCr(p.id);
    await expectErr(
      await pm().post(`change-requests/${fresh.id}/submit`, { expectedVersion: 9 }),
      409,
      'STALE_VERSION',
    );
    expect((await fetchCr(fresh.id)).status).toBe('draft');
  });

  it('two simultaneous submits: one request, one refusal', async () => {
    const p = await mkProject();
    const cr = await mkCr(p.id);
    const res = await Promise.all([submit(cr), submit(cr)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const list = await exec().get<{ items: unknown[] }>('approvals/requests', {
      query: { status: 'pending' },
    });
    expect(list.status).toBe(200);
    expect((await fetchCr(cr.id)).status).toBe('pending');
  });

  it('without an approval template the submission fails cleanly and the request stays a draft', async () => {
    const t = await h.freshOrg('NoTemplate');
    const api = h.api.as(t.owner.user, t.org.id);
    const pr = await api.post<{ id: string }>('projects', {
      title: 'P',
      code: k.code(),
      ownerMembershipId: t.owner.membership.id,
      startDate: '2026-12-14',
      targetDate: '2027-03-31',
    });
    expect(pr.status, pr.text).toBe(201);
    const cr = await api.post<ChangeRequestDto>(`projects/${pr.body.id}/change-requests`, body());
    expect(cr.status, cr.text).toBe(201);
    await expectErr(
      await api.post(`change-requests/${cr.body.id}/submit`, { expectedVersion: 1 }),
      422,
      'CHANGE_REQUEST_APPROVAL_NOT_CONFIGURED',
    );
    const again = await api.get<ChangeRequestDto>(`change-requests/${cr.body.id}`);
    expect(again.body).toMatchObject({ status: 'draft', approvalRequestId: null, version: 1 });
    // create + submit in one call rolls the whole creation back
    await expectErr(
      await api.post(`projects/${pr.body.id}/change-requests`, body({ submit: true })),
      422,
      'CHANGE_REQUEST_APPROVAL_NOT_CONFIGURED',
    );
    const list = await api.get<ChangeRequestListDto>(`projects/${pr.body.id}/change-requests`);
    expect(list.body.items).toHaveLength(1);
  });
});

describe('decisions', () => {
  it('approval marks the request approved and adds a planned budget line, atomically', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id, { costImpact: '500.00' });
    const res = await decide(exec(), cr, 'approve');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.status).toBe('approved');
    const done = await fetchCr(cr.id);
    expect(done).toMatchObject({
      status: 'approved',
      capabilities: { edit: false, submit: false, withdraw: false },
    });
    expect(done.decidedAt).not.toBeNull();
    expect(done.appliedBudgetLineId).not.toBeNull();
    const budget = await budgetOf(p.id);
    expect(budget.lines).toHaveLength(1);
    expect(budget.lines[0]).toMatchObject({
      id: done.appliedBudgetLineId,
      planned: '500.00',
      changeRequestId: cr.id,
      name: 'Add guest checkout',
    });
    expect(budget.totals.planned).toBe('500.00');
    expect((await audit(A(), 'change_request.approved')).some((a) => a.resourceId === cr.id)).toBe(
      true,
    );
    expect((await outbox(A(), 'change_request.approved')).some((e) => e.resourceId === cr.id)).toBe(
      true,
    );
  });

  it('a large cost activates the finance step: the request stays pending until the owner approves too', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id, { costImpact: '20000.00' });
    expect((await decide(exec(), cr, 'approve')).body.status).toBe('pending');
    expect((await fetchCr(cr.id)).status).toBe('pending');
    expect((await budgetOf(p.id)).lines).toHaveLength(0);
    expect((await decide(as('owner'), cr, 'approve')).body.status).toBe('approved');
    const done = await fetchCr(cr.id);
    expect(done.status).toBe('approved');
    expect((await budgetOf(p.id)).totals.planned).toBe('20000.00');
  });

  it('keeps cents exact when approved amounts add up (0.10 + 0.20)', async () => {
    const p = await mkProject();
    for (const cost of ['0.10', '0.20']) {
      const cr = await submitted(p.id, { costImpact: cost });
      expect((await decide(exec(), cr, 'approve')).status).toBe(200);
    }
    const budget = await budgetOf(p.id);
    expect(budget.totals.planned).toBe('0.30');
    expect(budget.lines.map((l) => l.planned)).toEqual(['0.10', '0.20']);
  });

  it('rejection needs a reason, records it and adds nothing to the budget', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id);
    const noReason = await decide(exec(), cr, 'reject');
    expect(noReason.status).toBe(422);
    const res = await decide(exec(), cr, 'reject', 'Out of scope for Q1');
    expect(res.body.status).toBe('rejected');
    const done = await fetchCr(cr.id);
    expect(done).toMatchObject({
      status: 'rejected',
      decisionNote: 'Out of scope for Q1',
      appliedBudgetLineId: null,
    });
    expect((await budgetOf(p.id)).lines).toHaveLength(0);
    await expectErr(
      await pm().patch(`change-requests/${cr.id}`, { expectedVersion: done.version, title: 'x' }),
      409,
      'CHANGE_REQUEST_NOT_EDITABLE',
    );
    await expectErr(await submit(done), 409, 'CHANGE_REQUEST_NOT_SUBMITTABLE');
  });

  it('"request changes" reopens the request for editing; a resubmission gets a new approval request', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id);
    expect((await decide(exec(), cr, 'request_changes', 'Lower the cost')).body.status).toBe(
      'changes_requested',
    );
    const back = await fetchCr(cr.id);
    expect(back).toMatchObject({ status: 'changes_requested', decisionNote: 'Lower the cost' });
    expect(back.capabilities.edit).toBe(true);
    const edited = await pm().patch<ChangeRequestDto>(`change-requests/${cr.id}`, {
      expectedVersion: back.version,
      costImpact: '100.00',
    });
    expect(edited.body.revision).toBe(2);
    const again = await submit(edited.body);
    expect(again.status, again.text).toBe(200);
    expect(again.body.approvalRequestId).not.toBe(cr.approvalRequestId);
    expect(again.body.decisionNote).toBeNull();
    // a decision on the OLD request can no longer touch the request
    const stale = await decide(exec(), cr, 'approve');
    expect([404, 409, 422]).toContain(stale.status);
    expect((await fetchCr(cr.id)).status).toBe('pending');
    expect((await decide(exec(), again.body, 'approve')).body.status).toBe('approved');
    expect((await budgetOf(p.id)).totals.planned).toBe('100.00');
  });

  it('a decision for the wrong revision never releases the request', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id);
    const res = await exec().post(`approvals/requests/${cr.approvalRequestId}/decisions`, {
      decision: 'approve',
      resourceRevision: cr.revision + 5,
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await fetchCr(cr.id)).status).toBe('pending');
    expect((await budgetOf(p.id)).lines).toHaveLength(0);
  });

  it('the requester cannot approve their own request (separation of duties)', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id);
    const res = await decide(pm(), cr, 'approve');
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await fetchCr(cr.id)).status).toBe('pending');
  });

  it('zero and negative cost approvals add no budget line', async () => {
    const p = await mkProject();
    for (const cost of ['0.00', '-100.00']) {
      const cr = await submitted(p.id, { costImpact: cost });
      expect((await decide(exec(), cr, 'approve')).status).toBe(200);
      expect((await fetchCr(cr.id)).appliedBudgetLineId).toBeNull();
    }
    expect((await budgetOf(p.id)).lines).toHaveLength(0);
  });

  it('a project without a budget currency approves the request but adds no line', async () => {
    const p = await mkProject({ budget: undefined, currency: undefined });
    const cr = await submitted(p.id);
    expect((await decide(exec(), cr, 'approve')).status).toBe(200);
    const done = await fetchCr(cr.id);
    expect(done).toMatchObject({ status: 'approved', appliedBudgetLineId: null, currency: null });
  });

  it('if the budget line cannot be created the whole decision rolls back', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id);
    const budgets = h.app.get(BudgetsService, { strict: false });
    const spy = vi.spyOn(budgets, 'applyApprovedChange').mockRejectedValue(new Error('boom'));
    let res;
    try {
      res = await decide(exec(), cr, 'approve');
    } finally {
      spy.mockRestore();
    }
    expect(res.status).toBe(500);
    expect((await fetchCr(cr.id)).status).toBe('pending');
    const req = await exec().get<{ status: string }>(`approvals/requests/${cr.approvalRequestId}`);
    expect(req.body.status).toBe('pending');
    expect((await decide(exec(), cr, 'approve')).body.status).toBe('approved');
  });
});

describe('withdrawing', () => {
  it('cancels a pending request in the approval engine too', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id);
    const res = await pm().post<ChangeRequestDto>(`change-requests/${cr.id}/withdraw`, {
      expectedVersion: cr.version,
      reason: 'No longer needed',
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ status: 'cancelled', decisionNote: 'No longer needed' });
    const req = await exec().get<{ status: string }>(`approvals/requests/${cr.approvalRequestId}`);
    expect(req.body.status).toBe('cancelled');
    expect((await decide(exec(), cr, 'approve')).status).toBeGreaterThanOrEqual(400);
    expect((await fetchCr(cr.id)).status).toBe('cancelled');
  });

  it('withdraws a draft, and refuses decided or already cancelled requests (409)', async () => {
    const p = await mkProject();
    const draft = await mkCr(p.id);
    const res = await pm().post<ChangeRequestDto>(`change-requests/${draft.id}/withdraw`, {
      expectedVersion: 1,
    });
    expect(res.body.status).toBe('cancelled');
    await expectErr(
      await pm().post(`change-requests/${draft.id}/withdraw`, {
        expectedVersion: res.body.version,
      }),
      409,
      'CHANGE_REQUEST_NOT_WITHDRAWABLE',
    );
    const cr = await submitted(p.id);
    await decide(exec(), cr, 'approve');
    const done = await fetchCr(cr.id);
    await expectErr(
      await pm().post(`change-requests/${cr.id}/withdraw`, { expectedVersion: done.version }),
      409,
      'CHANGE_REQUEST_NOT_WITHDRAWABLE',
    );
    const other = await mkCr(p.id);
    await expectErr(
      await pm().post(`change-requests/${other.id}/withdraw`, { expectedVersion: 7 }),
      409,
      'STALE_VERSION',
    );
    await expectErr(
      await pm().post(`change-requests/${other.id}/withdraw`, {}),
      422,
      'VALIDATION_FAILED',
    );
  });
});

describe('dashboard read model', () => {
  it('counts the requests waiting for a decision per project', async () => {
    const p = await mkProject();
    const quiet = await mkProject();
    await submitted(p.id);
    await submitted(p.id);
    await mkCr(p.id);
    const svc = h.app.get(ChangeRequestsService, { strict: false });
    const rows = await withTenant(
      A(),
      h.fx.orgA.users.owner.id,
      (tx) => svc.pendingCounts(tx, A(), [p.id, quiet.id]),
      { db: h.db },
    );
    expect(rows).toEqual([
      { projectId: p.id, pending: 2 },
      { projectId: quiet.id, pending: 0 },
    ]);
  });
});

describe('cross-tenant isolation', () => {
  let resources: MatrixResource[] = [];
  beforeAll(async () => {
    const orgB = h.fx.orgB;
    const bOwner = h.api.as(orgB.users.owner, orgB.id);
    const bp = await mkProject({}, orgB);
    const bc = await bOwner.post<ChangeRequestDto>(`projects/${bp.id}/change-requests`, body());
    expect(bc.status, bc.text).toBe(201);
    resources = [
      { name: 'list', orgId: orgB.id, path: `projects/${bp.id}/change-requests` },
      {
        name: 'create',
        orgId: orgB.id,
        path: `projects/${bp.id}/change-requests`,
        method: 'POST',
        body: body(),
      },
      { name: 'get', orgId: orgB.id, path: `change-requests/${bc.body.id}` },
      {
        name: 'update',
        orgId: orgB.id,
        path: `change-requests/${bc.body.id}`,
        method: 'PATCH',
        body: { expectedVersion: 1, title: 'x' },
      },
      {
        name: 'submit',
        orgId: orgB.id,
        path: `change-requests/${bc.body.id}/submit`,
        method: 'POST',
        body: { expectedVersion: 1 },
      },
      {
        name: 'withdraw',
        orgId: orgB.id,
        path: `change-requests/${bc.body.id}/withdraw`,
        method: 'POST',
        body: { expectedVersion: 1 },
      },
    ];
  });

  it('org A actors can neither see nor change org B change requests', async () => {
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: A() }];
    const readers = [{ name: 'pmA', user: h.fx.orgA.users.project_manager, orgId: A() }];
    const reads = resources.filter((r) => (r.method ?? 'GET') === 'GET');
    let n = 0;
    for (const c of [
      ...crossTenantMatrix(resources, owners),
      ...crossTenantMatrix(reads, readers),
    ]) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe((resources.length + reads.length) * 2);
  });

  it('row level security hides requests from another tenant', async () => {
    const p = await mkProject();
    const cr = await mkCr(p.id);
    const seen = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      (tx) => tx.changeRequest.findMany({ where: { id: cr.id } }),
      { db: h.db },
    );
    expect(seen).toEqual([]);
  });
});

describe('VIDEO-11: derived audit rows keep the channel', () => {
  it('approving a change request through MCP writes the decision and the derived row with channel mcp', async () => {
    const p = await mkProject();
    const cr = await submitted(p.id);
    const actor = await h.actor(A(), h.fx.orgA.users.executive);
    const res = await h.app
      .get(ToolRunner)
      .run(
        actor,
        'decide_approval',
        { id: cr.approvalRequestId, decision: 'approve', resourceRevision: cr.revision },
        { channel: 'mcp', clientName: 'Anthropic/ClaudeAI' },
      );
    expect(res.ok, JSON.stringify(res)).toBe(true);
    const decision = (await audit(A(), 'approval.decision.approve')).filter(
      (a) => a.resourceId === cr.approvalRequestId,
    );
    const derived = (await audit(A(), 'change_request.approved')).filter(
      (a) => a.resourceId === cr.id,
    );
    expect(decision).toHaveLength(1);
    expect(derived).toHaveLength(1);
    for (const row of [...decision, ...derived])
      expect(row).toMatchObject({ channel: 'mcp', clientName: 'Anthropic/ClaudeAI' });
  });
});

describe('closing the project', () => {
  it('archiving or deleting a project cancels its pending change requests', async () => {
    const owner = as('owner');
    const archived = await mkProject();
    const a = await submitted(archived.id);
    await archive(archived.id);
    expect((await fetchCr(a.id)).status).toBe('cancelled');

    const deleted = await mkProject();
    const b = await submitted(deleted.id);
    expect((await owner.delete(`projects/${deleted.id}`)).status).toBe(204);
    const inbox = await exec().get<{ items: { request: { id: string } }[] }>('approvals/inbox');
    const ids = inbox.body.items.map((i) => i.request.id);
    expect(ids).not.toContain(a.approvalRequestId);
    expect(ids).not.toContain(b.approvalRequestId);
    const cancelled = (await audit(A(), 'approval.request.cancel')).filter((e) =>
      [a.approvalRequestId, b.approvalRequestId].includes(e.resourceId),
    );
    expect(cancelled.map((e) => (e.summary as { reason: string }).reason).sort()).toEqual([
      'project archived',
      'project deleted',
    ]);
  });
});
