import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { withSystem } from '@plan/database';
import type { ActingClient } from '@plan/testing';
import { computeProgress } from '@plan/validation';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import type { ProjectProcedureDto, StageDto } from './stages.service.js';

// Delivery procedure (v1.2), task 5: the stage engine, gates through the approval engine, calculated progress, the
// status line and the client portal rule, on the real module stack and a real PostgreSQL (RLS enforced).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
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
const A = (): string => h.fx.orgA.id;
const sys = <T>(fn: Parameters<typeof withSystem<T>>[0], orgId = A()) =>
  withSystem(fn, { db: h.systemDb, context: { orgId } });

let seq = 0;
const code = (): string => `G${String(++seq).padStart(3, '0')}${Math.floor(Math.random() * 9)}`;

/** A T1 project: pm owns the project, team lead is tech lead, employee is QA, department manager is management. */
async function mkProject(title = 'Support agent'): Promise<string> {
  const list = await owner().get<{ items: { id: string; code: string }[] }>('procedure-templates');
  expect(list.status, list.text).toBe(200);
  const t1 = list.body.items.find((t) => t.code === 'T1')!;
  const m = h.fx.orgA.memberships;
  const res = await owner().post<{ id: string }>('projects', {
    title,
    code: code(),
    ownerMembershipId: m.project_manager.id,
    startDate: '2026-12-21',
    targetDate: '2027-04-30',
    procedure: {
      templateId: t1.id,
      chosenReason: 'An AI agent with two integrations',
      roles: [
        { role: 'project_owner', membershipId: m.project_manager.id },
        { role: 'tech_lead', membershipId: m.team_lead.id },
        { role: 'qa', membershipId: m.employee.id },
        { role: 'management', membershipId: m.department_manager.id },
        { role: 'checklist', membershipId: m.employee.id },
      ],
    },
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}

const url = (p: string, rest = '') => `projects/${p}/procedure${rest}`;
async function state(p: string, who = owner()): Promise<ProjectProcedureDto> {
  const res = await who.get<ProjectProcedureDto>(url(p));
  expect(res.status, res.text).toBe(200);
  return res.body;
}
const stage = (s: ProjectProcedureDto, c: string): StageDto => s.stages.find((x) => x.code === c)!;

/** Checks every criterion, links every output (https) and completes the stage, as the owner unless said otherwise. */
async function finish(p: string, c: string, who = owner()): Promise<ProjectProcedureDto> {
  const st = stage(await state(p), c);
  for (const cr of st.criteria) {
    if (cr.checked) continue;
    const r = await who.post(url(p, `/stages/${c}/criteria/${cr.key}/check`), {});
    expect(r.status, r.text).toBe(200);
  }
  for (const o of st.outputs) {
    if (o.linkKind) continue;
    const r = await who.put(url(p, `/stages/${c}/outputs/${o.key}/link`), {
      linkKind: 'url',
      url: `https://docs.example.com/${c}/${o.key}`,
    });
    expect(r.status, r.text).toBe(200);
  }
  const done = await who.post<ProjectProcedureDto>(url(p, `/stages/${c}/complete`), {});
  expect(done.status, done.text).toBe(200);
  return done.body;
}

async function gateRequest(gateId: string) {
  return sys((tx) =>
    tx.approvalRequest.findMany({
      where: { resourceType: 'procedure_gate', resourceId: gateId },
      orderBy: { createdAt: 'asc' },
    }),
  );
}

async function decide(
  gateId: string,
  decision: 'approve' | 'reject',
  reason?: string,
): Promise<void> {
  const requests = await gateRequest(gateId);
  const pending = requests.find((r) => r.status === 'pending')!;
  const res = await as('department_manager').post(`approvals/requests/${pending.id}/decisions`, {
    decision,
    resourceRevision: pending.resourceRevision,
    ...(reason ? { reason } : {}),
  });
  expect(res.status, res.text).toBe(200);
}

async function passG1(p: string): Promise<void> {
  await finish(p, 'S1');
  const s = await finish(p, 'S2');
  await decide(stage(s, 'G1').id, 'approve');
}

async function passG2(p: string): Promise<void> {
  await passG1(p);
  await finish(p, 'S3');
  await finish(p, 'S4');
  const s = await finish(p, 'S5');
  await decide(stage(s, 'G2').id, 'approve');
}

describe('stage engine', () => {
  it('starting S3 before G1 is approved is refused with STAGE_LOCKED naming G1', async () => {
    const p = await mkProject();
    const res = await owner().post<ErrBody>(url(p, '/stages/S3/start'), {});
    expect(res.status, res.text).toBe(409);
    expect(res.body.error.code).toBe('STAGE_LOCKED');
    expect(res.body.error.message).toContain('G1');
    expect(res.body.error.details?.blockedBy).toBe('G1');
  });

  it('completing S1 lists unchecked criteria, then unlinked required outputs', async () => {
    const p = await mkProject();
    const first = await owner().post<ErrBody>(url(p, '/stages/S1/complete'), {});
    expect(first.status, first.text).toBe(422);
    expect(first.body.error.code).toBe('STAGE_NOT_READY');
    const missing = first.body.error.details?.missing as string[];
    expect(missing.some((m) => m.startsWith('criterion:'))).toBe(true);

    for (const cr of stage(await state(p), 'S1').criteria) {
      await owner().post(url(p, `/stages/S1/criteria/${cr.key}/check`), {});
    }
    const second = await owner().post<ErrBody>(url(p, '/stages/S1/complete'), {});
    expect(second.status, second.text).toBe(422);
    const left = second.body.error.details?.missing as string[];
    expect(left.length).toBeGreaterThan(0);
    expect(left.every((m) => m.startsWith('output:'))).toBe(true);
  });

  it('links outputs: http refused, https / own knowledge page / own file accepted, foreign page 404', async () => {
    const p = await mkProject();
    const out = stage(await state(p), 'S1').outputs[0]!;
    const link = (body: Record<string, unknown>) =>
      owner().put<ErrBody>(url(p, `/stages/S1/outputs/${out.key}/link`), body);

    expect((await link({ linkKind: 'url', url: 'http://insecure.example.com' })).status).toBe(422);
    expect((await link({ linkKind: 'url', url: 'https://docs.example.com/a' })).status).toBe(200);

    const docOf = (orgId: string, membershipId: string) =>
      sys(
        (tx) =>
          tx.knowledgeDocument.create({
            data: {
              organizationId: orgId,
              title: 'Requirements',
              authorMembershipId: membershipId,
            },
            select: { id: true },
          }),
        orgId,
      );
    const mine = await docOf(A(), h.fx.orgA.memberships.owner.id);
    expect((await link({ linkKind: 'knowledge', knowledgePageId: mine.id })).status).toBe(200);
    const foreign = await docOf(h.fx.orgB.id, h.fx.orgB.memberships.owner.id);
    const refused = await link({ linkKind: 'knowledge', knowledgePageId: foreign.id });
    expect(refused.status, refused.text).toBe(404);

    const file = await sys((tx) =>
      tx.storedFile.create({
        data: {
          organizationId: A(),
          uploadedByMembershipId: h.fx.orgA.memberships.owner.id,
          resourceType: 'project',
          resourceId: p,
          fileName: 'brief.pdf',
          declaredMime: 'application/pdf',
          detectedMime: 'application/pdf',
          sizeBytes: BigInt(100),
          sha256: 'a'.repeat(64),
          storageKey: `test/${randomUUID()}`,
          status: 'clean',
          expiresAt: new Date(Date.now() + 3_600_000),
          completedAt: new Date(),
          scannedAt: new Date(),
        },
        select: { id: true },
      }),
    );
    expect((await link({ linkKind: 'file', fileId: file.id })).status).toBe(200);
    const linked = stage(await state(p), 'S1').outputs.find((o) => o.key === out.key)!;
    expect(linked).toMatchObject({ linkKind: 'file', fileId: file.id });
  });

  it('a member who neither owns the stage nor may update the project cannot complete it (403)', async () => {
    const p = await mkProject();
    // The employee is the QA holder (a project member with project_stage.update), not the owner of S1.
    const res = await as('employee').post<ErrBody>(url(p, '/stages/S1/start'), {});
    expect(res.status, res.text).toBe(403);
    expect(res.body.error.code).toBe('STAGE_NOT_OWNER');
    expect(res.body.error.details).toMatchObject({ code: 'S1', ownerRole: 'project_owner' });
    const done = await as('employee').post<ErrBody>(url(p, '/stages/S1/complete'), {});
    expect(done.status, done.text).toBe(403);
    expect(done.body.error.code).toBe('STAGE_NOT_OWNER');
  });

  it('canAct tells each caller which stages they may work on', async () => {
    const p = await mkProject();
    const qa = await state(p, as('employee'));
    expect(qa.can.work).toBe(true);
    expect(stage(qa, 'S1').canAct).toBe(false);
    expect(stage(qa, 'S8').canAct).toBe(true);
    expect(stage(qa, 'G1').canAct).toBe(false);
    const own = await state(p);
    expect(stage(own, 'S1').canAct).toBe(true);
    expect(stage(own, 'S8').canAct).toBe(true);
  });

  it('a draft procedure project becomes active when its first stage starts (audited)', async () => {
    const p = await mkProject();
    const status = async () =>
      (
        await sys((tx) =>
          tx.project.findFirstOrThrow({ where: { id: p }, select: { status: true } }),
        )
      ).status;
    await sys((tx) => tx.project.update({ where: { id: p }, data: { status: 'draft' } }));
    expect(await status()).toBe('draft');
    const started = await owner().post(url(p, '/stages/S1/start'), {});
    expect(started.status, started.text).toBe(200);
    expect(await status()).toBe('active');
    const audit = await sys((tx) =>
      tx.auditLog.findFirst({ where: { resourceId: p, operation: 'project.transition' } }),
    );
    expect(audit?.summary).toMatchObject({
      before: { status: 'draft' },
      after: { status: 'active' },
    });
  });

  it('ticking every criterion and linking every required output never completes the stage by itself', async () => {
    const p = await mkProject();
    const started = await owner().post(url(p, '/stages/S1/start'), {});
    expect(started.status, started.text).toBe(200);
    const st = stage(await state(p), 'S1');
    for (const cr of st.criteria) {
      const r = await owner().post(url(p, `/stages/S1/criteria/${cr.key}/check`), {});
      expect(r.status, r.text).toBe(200);
    }
    for (const o of st.outputs) {
      const r = await owner().put(url(p, `/stages/S1/outputs/${o.key}/link`), {
        linkKind: 'url',
        url: `https://docs.example.com/S1/${o.key}`,
      });
      expect(r.status, r.text).toBe(200);
    }
    const ready = stage(await state(p), 'S1');
    expect(ready.status).toBe('in_progress');
    expect(ready.missing).toEqual([]);
    expect(ready.completedAt).toBeNull();
    const done = await owner().post<ProjectProcedureDto>(url(p, '/stages/S1/complete'), {});
    expect(done.status, done.text).toBe(200);
    expect(stage(done.body, 'S1').status).toBe('done');
  });

  it('gate requests carry a subject: project title and gate, in both languages, linking to the Procedure tab', async () => {
    const p = await mkProject('HRSD Portal');
    await finish(p, 'S1');
    const s = await finish(p, 'S2');
    const g1 = stage(s, 'G1');
    const subject = {
      title: 'HRSD Portal',
      titleAr: 'HRSD Portal',
      detail: `G1 ${g1.name}`,
      detailAr: `G1 ${g1.nameAr}`,
      link: `/projects/${p}/procedure`,
    };
    const inbox = await as('department_manager').get<{
      items: { request: { id: string; subject: unknown } }[];
    }>('approvals/inbox');
    expect(inbox.status, inbox.text).toBe(200);
    const item = inbox.body.items.find((i) => i.request.id === g1.approvalRequestId);
    expect(item?.request.subject).toEqual(subject);
    const detail = await as('department_manager').get<{ subject: unknown }>(
      `approvals/requests/${g1.approvalRequestId}`,
    );
    expect(detail.status, detail.text).toBe(200);
    expect(detail.body.subject).toEqual(subject);
  });

  it('S1 + S2 done: G1 pending with one procedure_gate request; the public approvals API refuses the type', async () => {
    const p = await mkProject();
    await finish(p, 'S1');
    expect(stage(await state(p), 'G1').status).toBe('locked');
    const s = await finish(p, 'S2');
    const g1 = stage(s, 'G1');
    expect(g1.status).toBe('pending');
    const requests = await gateRequest(g1.id);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.status).toBe('pending');
    expect(g1.approvalRequestId).toBe(requests[0]!.id);
    const steps = await sys((tx) =>
      tx.approvalStepApprover.findMany({ where: { requestId: requests[0]!.id } }),
    );
    expect(steps.map((a) => a.membershipId)).toEqual([h.fx.orgA.memberships.department_manager.id]);

    const forged = await owner().post('approvals/requests', {
      templateKey: 'procedure_gate',
      resourceType: 'procedure_gate',
      resourceId: g1.id,
      resourceRevision: 1,
    });
    expect(forged.status, forged.text).toBe(403);
  });

  it('approving G1 opens S3, S4, S5; rejecting G2 sends S5 back to in progress with the reason', async () => {
    const p = await mkProject();
    await passG1(p);
    let s = await state(p);
    expect(stage(s, 'G1').status).toBe('approved');
    for (const c of ['S3', 'S4', 'S5']) expect(stage(s, c).status).toBe('open');
    expect(stage(s, 'S6').status).toBe('locked');

    await finish(p, 'S3');
    await finish(p, 'S4');
    s = await finish(p, 'S5');
    await decide(stage(s, 'G2').id, 'reject', 'The test plan misses the CI rules');
    s = await state(p);
    expect(stage(s, 'G2').status).toBe('rejected');
    expect(stage(s, 'S5')).toMatchObject({
      status: 'in_progress',
      rejectionReason: 'The test plan misses the CI rules',
    });
    expect(stage(s, 'S4').status).toBe('done');

    // completing S5 again resubmits G2 (a second request, revision 2)
    s = await finish(p, 'S5');
    expect(stage(s, 'G2').status).toBe('pending');
    const requests = await gateRequest(stage(s, 'G2').id);
    expect(requests.map((r) => [r.status, r.resourceRevision])).toEqual([
      ['rejected', 1],
      ['pending', 2],
    ]);
  });

  it('the project owner and managers decide a gate from the project; others cannot; sending back needs a reason', async () => {
    const p = await mkProject();
    const g1Url = url(p, '/gates/G1/decision');
    // Locked: nothing to decide yet, whoever asks.
    expect((await as('project_manager').post(g1Url, { decision: 'approve' })).status).toBe(409);
    await finish(p, 'S1');
    const g1 = stage(await finish(p, 'S2'), 'G1');

    // The QA holder is in the project but neither leads it nor approves the gate.
    expect(stage(await state(p, as('employee')), 'G1').canDecide).toBe(false);
    expect((await as('employee').post(g1Url, { decision: 'approve' })).status).toBe(403);
    // The named approver, as on the Approvals page.
    expect(stage(await state(p, as('department_manager')), 'G1').canDecide).toBe(true);
    // The project owner is not an approver of the request, but leads the project.
    expect(stage(await state(p, as('project_manager')), 'G1').canDecide).toBe(true);

    const noReason = await as('project_manager').post(g1Url, { decision: 'send_back' });
    expect(noReason.status, noReason.text).toBe(422);
    const back = await as('project_manager').post<ProjectProcedureDto>(g1Url, {
      decision: 'send_back',
      reason: 'The scope misses the users',
    });
    expect(back.status, back.text).toBe(200);
    expect(stage(back.body, 'G1').status).toBe('rejected');
    expect(stage(back.body, 'S2')).toMatchObject({
      status: 'in_progress',
      rejectionReason: 'The scope misses the users',
    });

    await finish(p, 'S2');
    const ok = await as('project_manager').post<ProjectProcedureDto>(g1Url, {
      decision: 'approve',
    });
    expect(ok.status, ok.text).toBe(200);
    expect(stage(ok.body, 'G1')).toMatchObject({
      status: 'approved',
      canDecide: false,
      completedByMembershipId: h.fx.orgA.memberships.project_manager.id,
    });
    expect(stage(ok.body, 'S3').status).toBe('open');
    // Decided once; the request keeps who decided.
    expect((await owner().post(g1Url, { decision: 'approve' })).status).toBe(409);
    const requests = await gateRequest(g1.id);
    expect(requests.map((r) => r.status)).toEqual(['changes_requested', 'approved']);
    const decisions = await sys((tx) =>
      tx.approvalDecision.findMany({ where: { requestId: requests[1]!.id } }),
    );
    expect(decisions.map((d) => d.actorMembershipId)).toEqual([
      h.fx.orgA.memberships.project_manager.id,
    ]);
  });

  it('the member who completed the phase cannot approve its gate (project page or approvals page)', async () => {
    const p = await mkProject();
    const manager = as('department_manager'); // the named approver of every gate
    await sys((tx) =>
      tx.projectRole.updateMany({
        where: { projectId: p, role: 'project_owner' },
        data: { membershipId: h.fx.orgA.memberships.department_manager.id },
      }),
    );
    await finish(p, 'S1', manager);
    const g1 = stage(await finish(p, 'S2'), 'G1');

    // The named approver finished S1 and the organization owner S2: neither decides, here or on the Approvals page.
    for (const who of [manager, owner()]) {
      expect(stage(await state(p, who), 'G1')).toMatchObject({
        canDecide: false,
        waitingForOther: true,
      });
      const fromProject = await who.post<ErrBody>(url(p, '/gates/G1/decision'), {
        decision: 'approve',
      });
      expect(fromProject.status, fromProject.text).toBe(403);
      expect(fromProject.body.error.code).toBe('SELF_APPROVAL');
      const fromApprovals = await who.post<ErrBody>(
        `approvals/requests/${g1.approvalRequestId}/decisions`,
        { decision: 'approve', resourceRevision: 1 },
      );
      expect(fromApprovals.status, fromApprovals.text).toBe(403);
      expect(fromApprovals.body.error.code).toBe('SELF_APPROVAL');
    }
    const denied = await sys((tx) =>
      tx.auditLog.findMany({ where: { resourceId: g1.approvalRequestId!, outcome: 'denied' } }),
    );
    expect(denied).toHaveLength(4);
    // Nobody was added to the request by being refused.
    const named = await sys((tx) =>
      tx.approvalStepApprover.findMany({ where: { requestId: g1.approvalRequestId! } }),
    );
    const excluded = [h.fx.orgA.memberships.department_manager.id, h.fx.orgA.memberships.owner.id];
    expect(named.filter((a) => excluded.includes(a.membershipId))).toEqual([]);
    expect(stage(await state(p), 'G1').status).toBe('pending');
  });

  it('a different lead can approve, also when nobody could be asked', async () => {
    const p = await mkProject();
    await sys((tx) =>
      tx.projectRole.updateMany({
        where: { projectId: p, role: 'management' },
        data: { membershipId: h.fx.orgA.memberships.owner.id },
      }),
    );
    await finish(p, 'S1');
    await finish(p, 'S2');
    const pm = as('project_manager');
    expect(stage(await state(p, pm), 'G1')).toMatchObject({
      status: 'pending',
      canDecide: true,
      waitingForOther: false,
    });
    const ok = await pm.post<ProjectProcedureDto>(url(p, '/gates/G1/decision'), {
      decision: 'approve',
    });
    expect(ok.status, ok.text).toBe(200);
    expect(stage(ok.body, 'G1').status).toBe('approved');
  });

  it('a request whose own list misses somebody who finished the phase: the project page still refuses', async () => {
    const p = await mkProject();
    const manager = as('department_manager');
    await sys((tx) =>
      tx.projectRole.updateMany({
        where: { projectId: p, role: 'project_owner' },
        data: { membershipId: h.fx.orgA.memberships.department_manager.id },
      }),
    );
    await finish(p, 'S1', manager);
    await finish(p, 'S2', manager);
    // The request is frozen and names the manager only, like one from before the rule names nobody.
    await sys((tx) =>
      tx.projectStage.updateMany({
        where: { projectId: p, code: 'S2' },
        data: { completedByMembershipId: h.fx.orgA.memberships.owner.id },
      }),
    );
    const res = await owner().post<ErrBody>(url(p, '/gates/G1/decision'), { decision: 'approve' });
    expect(res.status, res.text).toBe(403);
    expect(res.body.error.code).toBe('SELF_APPROVAL');
  });

  it('reopening a stage while its gate is pending cancels the gate request and a re-completion resubmits it', async () => {
    const p = await mkProject();
    await finish(p, 'S1');
    const first = stage(await finish(p, 'S2'), 'G1');
    const reopened = await as('department_manager').post<ProjectProcedureDto>(
      url(p, '/stages/S2/reopen'),
      { reason: 'The scope changed' },
    );
    expect(reopened.status, reopened.text).toBe(200);
    expect(stage(reopened.body, 'G1')).toMatchObject({ status: 'locked', approvalRequestId: null });
    // The cancelled request does not send the phase back a second time.
    expect(stage(reopened.body, 'S2')).toMatchObject({
      status: 'in_progress',
      reopenReason: 'The scope changed',
      rejectionReason: null,
    });
    expect(stage(reopened.body, 'S1').status).toBe('done');
    const [cancelled] = await gateRequest(first.id);
    expect(cancelled).toMatchObject({ status: 'cancelled', finalReason: 'The scope changed' });
    const inbox = await as('department_manager').get<{ items: { request: { id: string } }[] }>(
      'approvals/inbox',
    );
    expect(inbox.body.items.map((i) => i.request.id)).not.toContain(first.approvalRequestId);

    const again = stage(await finish(p, 'S2'), 'G1');
    expect(again.status).toBe('pending');
    expect(again.approvalRequestId).not.toBe(first.approvalRequestId);
    expect((await gateRequest(first.id)).map((r) => [r.status, r.resourceRevision])).toEqual([
      ['cancelled', 1],
      ['pending', 2],
    ]);
  });

  /** Everything up to G3: three gates approved by the management holder, the work done by the owner. */
  async function passG3(p: string): Promise<void> {
    await passG2(p);
    const before = (await state(p)).stages;
    const at = (c: string) => before.find((x) => x.code === c)!.position;
    const build = before.filter(
      (x) => x.kind === 'stage' && x.position > at('G2') && x.position < at('G3'),
    );
    for (const s of build) await finish(p, s.code);
    await decide(stage(await state(p), 'G3').id, 'approve');
  }

  it('after reopening S3 and re-approving G2, G3 is resubmitted; the approver of G2 can decide the G3 that follows from it', async () => {
    const p = await mkProject();
    await passG3(p);
    const manager = as('department_manager');
    const back = await manager.post<ProjectProcedureDto>(url(p, '/stages/S3/reopen'), {
      reason: 'The architecture changed',
    });
    expect(back.status, back.text).toBe(200);
    expect(stage(back.body, 'G1').status).toBe('approved');
    for (const c of ['G2', 'G3', 'S11']) expect(stage(back.body, c).status).toBe('locked');
    expect(stage(back.body, 'S8').status).toBe('done');

    const s = await finish(p, 'S3');
    expect(stage(s, 'G2').status).toBe('pending');
    expect(stage(s, 'G3').status).toBe('locked');
    await decide(stage(s, 'G2').id, 'approve');
    const after = await state(p, manager);
    expect(stage(after, 'G2').status).toBe('approved');
    expect(stage(after, 'G3')).toMatchObject({ status: 'pending', canDecide: true });
    await decide(stage(after, 'G3').id, 'approve');
    expect(stage(await state(p), 'S11').status).toBe('open');
  });

  it('a build-phase stage cannot complete while G2 is relocked', async () => {
    const p = await mkProject();
    await passG2(p);
    const started = await owner().post(url(p, '/stages/S8/start'), {});
    expect(started.status, started.text).toBe(200);
    const key = stage(await state(p), 'S8').criteria[0]!.key;
    await owner().post(url(p, `/stages/S8/criteria/${key}/check`), {});
    const back = await owner().post<ProjectProcedureDto>(url(p, '/stages/S3/reopen'), {
      reason: 'The architecture changed',
    });
    expect(back.status, back.text).toBe(200);
    expect(stage(back.body, 'S8')).toMatchObject({ status: 'locked', blockedBy: 'G2' });
    const res = await owner().post<ErrBody>(url(p, '/stages/S8/complete'), {});
    expect(res.status, res.text).toBe(409);
    expect(res.body.error.code).toBe('STAGE_LOCKED');
    expect(res.body.error.details?.blockedBy).toBe('G2');

    // Passing G2 again opens it with what was ticked.
    const s = await finish(p, 'S3');
    await decide(stage(s, 'G2').id, 'approve');
    const open = stage(await state(p), 'S8');
    expect(open.status).toBe('open');
    expect(open.criteria.find((c) => c.key === key)?.checked).toBe(true);
  });

  it('reopening a stage leaves the unstarted stages of its own phase open', async () => {
    const p = await mkProject();
    await passG1(p);
    await finish(p, 'S3');
    const back = await owner().post<ProjectProcedureDto>(url(p, '/stages/S3/reopen'), {
      reason: 'One more diagram',
    });
    expect(back.status, back.text).toBe(200);
    expect(stage(back.body, 'S4').status).toBe('open');
    await finish(p, 'S3');
    await finish(p, 'S4');
    expect(stage(await finish(p, 'S5'), 'G2').status).toBe('pending');
  });

  it('a procedure project cannot be delivered before G3 is approved', async () => {
    const p = await mkProject();
    const deliver = async () => {
      const { version } = (await owner().get<{ version: number }>(`projects/${p}`)).body;
      return owner().post<ErrBody>(`projects/${p}/transitions`, {
        to: 'delivered',
        expectedVersion: version,
      });
    };
    const blockers = (res: { body: ErrBody }) =>
      res.body.error.details?.blockers as { code: string; codes: string[] }[];
    await passG2(p);
    const early = await deliver();
    expect(early.status, early.text).toBe(422);
    expect(early.body.error.code).toBe('DELIVERY_GATES_NOT_MET');
    expect(blockers(early).find((b) => b.code === 'PROCEDURE_GATES_PENDING')?.codes).toEqual([
      'G3',
    ]);
    expect(blockers(early).find((b) => b.code === 'REQUIRED_STAGES_OPEN')?.codes).toContain('S11');
    // The project page says the same before anybody tries.
    const detail = await owner().get<{ deliveryBlockers: unknown[] }>(`projects/${p}`);
    expect(detail.body.deliveryBlockers).toEqual(blockers(early));

    for (const s of (await state(p)).stages)
      if (s.kind === 'stage' && s.status === 'open' && !['S11', 'S12', 'M1'].includes(s.code))
        await finish(p, s.code);
    await decide(stage(await state(p), 'G3').id, 'approve');
    for (const s of (await state(p)).stages)
      if (s.kind === 'stage' && s.status === 'open') await finish(p, s.code);
    const ok = await deliver();
    expect(ok.status, ok.text).toBe(200);
  });

  it('archiving a project cancels a waiting gate; restoring it asks again', async () => {
    const p = await mkProject();
    await finish(p, 'S1');
    const g1 = stage(await finish(p, 'S2'), 'G1');
    const move = async (to: string) => {
      const { version } = (await owner().get<{ version: number }>(`projects/${p}`)).body;
      const res = await owner().post(`projects/${p}/transitions`, { to, expectedVersion: version });
      expect(res.status, res.text).toBe(200);
    };
    await move('archived');
    const closed = await state(p);
    expect(stage(closed, 'G1')).toMatchObject({ status: 'locked', approvalRequestId: null });
    expect(stage(closed, 'S2')).toMatchObject({ status: 'done', rejectionReason: null });
    expect((await gateRequest(g1.id)).map((r) => [r.status, r.finalReason])).toEqual([
      ['cancelled', 'project archived'],
    ]);
    await move('active');
    const back = stage(await state(p), 'G1');
    expect(back.status).toBe('pending');
    expect((await gateRequest(g1.id)).map((r) => r.status)).toEqual(['cancelled', 'pending']);
  });

  it('a locked gate never has a pending request', async () => {
    const orphans = await sys(
      (tx) =>
        tx.$queryRaw<{ id: string }[]>`
          SELECT r.id FROM approval_requests r
            JOIN project_stages s ON s.id = r.resource_id AND s.organization_id = r.organization_id
           WHERE r.resource_type = 'procedure_gate' AND r.status = 'pending' AND s.status <> 'pending'`,
    );
    expect(orphans).toEqual([]);
  });

  it('starting S10 before S8 is done is refused with STAGE_LOCKED naming S8', async () => {
    const p = await mkProject();
    await passG2(p);
    const res = await owner().post<ErrBody>(url(p, '/stages/S10/start'), {});
    expect(res.status, res.text).toBe(409);
    expect(res.body.error.code).toBe('STAGE_LOCKED');
    expect(res.body.error.details?.blockedBy).toBe('S8');
  });

  it('progress follows computeProgress and is capped at the first unapproved gate', async () => {
    const p = await mkProject();
    await finish(p, 'S1');
    let s = await finish(p, 'S2');
    const capG1 = stage(s, 'S1').weight + stage(s, 'S2').weight;
    expect(s.progress.cap).toBe(capG1);
    expect(s.progress.progress).toBe(capG1);

    await decide(stage(s, 'G1').id, 'approve');
    await finish(p, 'S3');
    s = await state(p);
    const expected = computeProgress({
      stages: s.stages.map((x) => ({
        code: x.code,
        kind: x.kind,
        position: x.position,
        weight: x.weight,
        status: x.status as never,
      })),
      buildTasks: [],
    });
    expect(s.progress.progress).toBe(expected.value);
    const res = await owner().get<{ progress: number }>(url(p, '/progress'));
    expect(res.status).toBe(200);
    expect(res.body.progress).toBe(expected.value);
    // the project detail shows the same value
    const detail = await owner().get<{ progress: { ratio: number } }>(`projects/${p}`);
    expect(detail.body.progress.ratio).toBeCloseTo(expected.value / 100, 5);
  });

  it('the starting plan opens its sprints with the tasks due in them', async () => {
    const p = await mkProject('Sprint plan');
    const res = await owner().post<{ tasks: number; sprints: number }>(
      `projects/${p}/procedure/starter-plan`,
      { locale: 'en' },
    );
    expect(res.status, res.text).toBeLessThan(300);
    expect(res.body.sprints).toBeGreaterThan(0);
    const list = await owner().get<{ items: { taskCount: number }[] }>(`projects/${p}/sprints`);
    const planned = list.body.items.reduce((n, s) => n + s.taskCount, 0);
    expect(planned).toBeGreaterThan(0);
    expect(planned).toBeLessThanOrEqual(res.body.tasks);
    expect(list.body.items.filter((s) => s.taskCount > 0).length).toBeGreaterThan(1);
    // Every C1 task starts with the checklist holder; the other stages' tasks start unassigned.
    const tasks = await sys((tx) =>
      tx.task.findMany({ where: { projectId: p }, include: { assignees: true } }),
    );
    const c1 = tasks.filter((t) => t.stageCode === 'C1');
    expect(c1.length).toBeGreaterThan(0);
    for (const t of c1) {
      expect(t.assignees.map((a) => a.membershipId)).toEqual([h.fx.orgA.memberships.employee.id]);
    }
    expect(tasks.filter((t) => t.stageCode === 'S1').every((t) => !t.assignees.length)).toBe(true);
  });

  it('the status line in English and Arabic', async () => {
    const p = await mkProject('Partner portal');
    await finish(p, 'S1');
    const s = await state(p);
    const w = stage(s, 'S1').weight;
    expect(s.progress.statusLine.en).toBe(
      `Partner portal is ${w}% complete. Current stage: S2 ${stage(s, 'S2').name}. ` +
        `Next: G1 ${stage(s, 'G1').name}. Expected close: 2027-04-30. Blockers: none.`,
    );
    expect(s.progress.statusLine.ar).toBe(
      `مشروع Partner portal مكتمل بنسبة ${w}%. المرحلة الحالية: S2 ${stage(s, 'S2').nameAr}. ` +
        `التالي: G1 ${stage(s, 'G1').nameAr}. الإغلاق المتوقع: 2027-04-30. العوائق: لا يوجد.`,
    );
  });

  it('management reopens a done stage with a reason (later unstarted stages lock again); no reason is refused', async () => {
    const p = await mkProject();
    await passG1(p);
    const noReason = await as('department_manager').post(url(p, '/stages/S2/reopen'), {});
    expect(noReason.status, noReason.text).toBe(422);
    const notManager = await as('employee').post(url(p, '/stages/S2/reopen'), {
      reason: 'Scope changed',
    });
    expect(notManager.status, notManager.text).toBe(403);
    const res = await as('department_manager').post<ProjectProcedureDto>(
      url(p, '/stages/S2/reopen'),
      { reason: 'The client changed the scope' },
    );
    expect(res.status, res.text).toBe(200);
    expect(stage(res.body, 'S2')).toMatchObject({
      status: 'in_progress',
      reopenReason: 'The client changed the scope',
    });
    for (const c of ['S3', 'S4', 'S5']) expect(stage(res.body, c).status).toBe('locked');
    expect(stage(res.body, 'G1').status).toBe('locked');
  });

  it('every command is audited', async () => {
    const p = await mkProject();
    await owner().post(url(p, '/stages/S1/start'), {});
    await finish(p, 'S1');
    const ops = await sys((tx) =>
      tx.auditLog.findMany({
        where: { resourceType: 'project', resourceId: p, operation: { startsWith: 'procedure.' } },
        select: { operation: true },
      }),
    );
    const names = new Set(ops.map((o) => o.operation));
    for (const op of [
      'procedure.project.instantiated',
      'procedure.stage.started',
      'procedure.criterion.checked',
      'procedure.output.linked',
      'procedure.stage.completed',
    ]) {
      expect(names.has(op), op).toBe(true);
    }
  });
});

describe('client portal', () => {
  it('a client sees shared deliverables of a procedure project only once S8 is done', async () => {
    const p = await mkProject();
    const pm = as('project_manager');
    const user = await h.factories.user({
      issuer: h.issuer.issuer,
      displayName: 'Procedure client',
      email: `proc-client-${Date.now()}@clients.test`,
    });
    const membership = await h.factories.membership(A(), user.id, {});
    await h.factories.grantRole(A(), membership.id, h.fx.orgA.roles.client.id, {
      type: 'organization',
    });
    const client = h.api.as(user, A());
    const d = await owner().post<{ id: string }>(`projects/${p}/deliverables`, {
      name: 'Proof of concept',
    });
    expect(d.status, d.text).toBe(201);
    // Fixture-only: a finished upload as the deliverable's first version (no object store needed).
    await sys(async (tx) => {
      const file = await tx.storedFile.create({
        data: {
          organizationId: A(),
          uploadedByMembershipId: h.fx.orgA.memberships.project_manager.id,
          resourceType: 'deliverable',
          resourceId: d.body.id,
          fileName: 'poc.pdf',
          declaredMime: 'application/pdf',
          detectedMime: 'application/pdf',
          sizeBytes: BigInt(1000),
          sha256: 'a'.repeat(64),
          storageKey: `test/${randomUUID()}`,
          status: 'clean',
          expiresAt: new Date(Date.now() + 3_600_000),
          completedAt: new Date(),
          scannedAt: new Date(),
        },
      });
      await tx.deliverableVersion.create({
        data: {
          organizationId: A(),
          deliverableId: d.body.id,
          versionNo: 1,
          fileId: file.id,
          createdByMembershipId: h.fx.orgA.memberships.project_manager.id,
        },
      });
    });
    const g = await pm.post(`projects/${p}/client-access/grants`, {
      membershipId: membership.id,
    });
    expect(g.status, g.text).toBe(201);
    const sh = await pm.put(`projects/${p}/client-access/shares`, {
      resourceType: 'deliverable',
      resourceId: d.body.id,
    });
    expect(sh.status, sh.text).toBe(200);

    const seen = async () =>
      (await client.get<{ deliverables: { id: string }[] }>(`portal/projects/${p}`)).body
        .deliverables;
    expect(await seen()).toEqual([]);
    // Both sides are told why: the client in plain words, the team with the stage that unlocks it.
    const hidden = async () =>
      (await client.get<{ workHidden: boolean }>(`portal/projects/${p}`)).body.workHidden;
    const hold = async () =>
      (
        await pm.get<{
          procedureHold: { requires: { code: string }; current: { code: string } | null } | null;
        }>(`projects/${p}/client-access`)
      ).body.procedureHold;
    expect(await hidden()).toBe(true);
    expect(await hold()).toMatchObject({ requires: { code: 'S8' }, current: { code: 'S1' } });

    await passG2(p);
    await finish(p, 'S6');
    await finish(p, 'S7');
    await finish(p, 'S8');
    expect((await seen()).map((x) => x.id)).toEqual([d.body.id]);
    expect(await hidden()).toBe(false);
    expect(await hold()).toBeNull();
  });
});
