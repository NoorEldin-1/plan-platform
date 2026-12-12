import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import {
  buildWorld,
  def,
  FakeResource,
  makeTemplate,
  newResourceId,
  role,
  stepOf,
  sys,
  type Person,
  type World,
} from './approvals.test-support.js';

// Role approvers resolve from grants at organization scope, the submitter's department, AND the resource's
// workspace / project (taken from the hook snapshot, or from the request data when there is no hook).

let h: OrgAccessHarness;
let w: World;
let ws1: string;
let ws2: string;
let pr1: string;
let pr2: string;
let pmWs1: Person;
let pmWs2: Person;
let pmPr1: Person;
let pmPr2: Person;
let pmOrg: Person;
let pmSuspended: Person;
let pmRevoked: Person;

async function makeProject(code: string, workspaceId: string): Promise<string> {
  const row = await sys(h, w.orgId, (tx) =>
    tx.project.create({
      data: {
        organizationId: w.orgId,
        code,
        title: code,
        ownerMembershipId: w.owner.id,
        workspaceId,
        startDate: new Date('2026-12-14'),
        targetDate: new Date('2027-03-31'),
      },
    }),
  );
  return row.id;
}

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  w = await buildWorld(h);
  const f = h.factories;
  await f.role(w.orgId, {
    key: 'pm',
    name: 'pm',
    permissions: ['approval.decide', 'approval.read'],
  });
  ws1 = (await f.workspace(w.orgId, { name: 'WS1' })).id;
  ws2 = (await f.workspace(w.orgId, { name: 'WS2' })).id;
  pr1 = await makeProject('SCP1', ws1);
  pr2 = await makeProject('SCP2', ws2);

  const holder = async (label: string, scope?: { type: 'workspace' | 'project'; id: string }) => {
    const p = await w.person([], { label, departmentId: null });
    await f.grantRole(w.orgId, p.id, 'pm', scope ?? { type: 'organization' });
    return p;
  };
  pmWs1 = await holder('PM ws1', { type: 'workspace', id: ws1 });
  pmWs2 = await holder('PM ws2', { type: 'workspace', id: ws2 });
  pmPr1 = await holder('PM pr1', { type: 'project', id: pr1 });
  pmPr2 = await holder('PM pr2', { type: 'project', id: pr2 });
  pmOrg = await holder('PM org');
  pmSuspended = await holder('PM suspended', { type: 'project', id: pr1 });
  await sys(h, w.orgId, (tx) =>
    tx.membership.update({ where: { id: pmSuspended.id }, data: { status: 'suspended' } }),
  );
  pmRevoked = await holder('PM revoked', { type: 'project', id: pr1 });
  await sys(h, w.orgId, (tx) =>
    tx.membershipRoleGrant.updateMany({
      where: { membershipId: pmRevoked.id },
      data: { revokedAt: new Date() },
    }),
  );
});
afterAll(async () => {
  await h?.close();
});

const names = (ids: string[]) => ids.sort();
const idsOf = (...ps: Person[]) => names(ps.map((p) => p.id));

async function firstStepApprovers(requestId: string): Promise<string[]> {
  const detail = await w.approvals.get(await w.requester.actor(), requestId);
  return names(detail.steps[0]!.approvers.map((a) => a.membershipId));
}

async function submitRole(data: Record<string, unknown>, resourceType?: string) {
  const tpl = await makeTemplate(
    w,
    def(w, [stepOf('pm', [role('pm')], { rule: { mode: 'any' } })]),
    resourceType ? { resourceType } : {},
  );
  return w.approvals.submit(await w.requester.actor(), {
    templateId: tpl.id,
    resourceType: tpl.resourceType,
    resourceId: newResourceId(),
    resourceRevision: 1,
    data,
  });
}

describe('role approvers from the request data (resource type without a hook)', () => {
  it('project scope: holders at that project and organization-wide holders, nobody else', async () => {
    const req = await submitRole({ projectId: pr1 });
    expect(await firstStepApprovers(req.id)).toEqual(idsOf(pmPr1, pmOrg));
  });

  it('workspace scope: holders at that workspace and organization-wide holders', async () => {
    const req = await submitRole({ workspaceId: ws2 });
    expect(await firstStepApprovers(req.id)).toEqual(idsOf(pmWs2, pmOrg));
  });

  it('project and workspace together: both scopes count', async () => {
    const req = await submitRole({ projectId: pr1, workspaceId: ws1 });
    expect(await firstStepApprovers(req.id)).toEqual(idsOf(pmPr1, pmWs1, pmOrg));
  });

  it('suspended members and revoked grants never count', async () => {
    const req = await submitRole({ projectId: pr1 });
    const ids = await firstStepApprovers(req.id);
    expect(ids).not.toContain(pmSuspended.id);
    expect(ids).not.toContain(pmRevoked.id);
  });

  it('without a scope only the organization-wide holders resolve', async () => {
    const req = await submitRole({});
    expect(await firstStepApprovers(req.id)).toEqual(idsOf(pmOrg));
  });

  it('a malformed or unknown scope id grants nothing extra', async () => {
    const bad = await submitRole({ projectId: 'not-a-uuid', workspaceId: 42 });
    expect(await firstStepApprovers(bad.id)).toEqual(idsOf(pmOrg));
    const unknown = await submitRole({ projectId: newResourceId() });
    expect(await firstStepApprovers(unknown.id)).toEqual(idsOf(pmOrg));
  });

  it('a scoped holder sees the request in the inbox and may decide it; a holder elsewhere may not', async () => {
    const req = await submitRole({ projectId: pr2 });
    const inbox = await w.approvals.inbox(await pmPr2.actor(), {
      limit: 50,
      includeDelegated: true,
    });
    expect(inbox.items.map((i) => i.request.id)).toContain(req.id);
    const other = await w.approvals.inbox(await pmPr1.actor(), {
      limit: 50,
      includeDelegated: true,
    });
    expect(other.items.map((i) => i.request.id)).not.toContain(req.id);

    const done = await w.approvals.decide(await pmPr2.actor(), req.id, {
      decision: 'approve',
      resourceRevision: 1,
    });
    expect(done.status).toBe('approved');
  });

  it('the scope is frozen with the request: a later step resolves from the same project', async () => {
    const tpl = await makeTemplate(
      w,
      def(w, [
        stepOf('first', [{ type: 'person', membershipId: w.manager.id }]),
        stepOf('second', [role('pm')], { rule: { mode: 'any' } }),
      ]),
    );
    const req = await w.approvals.submit(await w.requester.actor(), {
      templateId: tpl.id,
      resourceType: tpl.resourceType,
      resourceId: newResourceId(),
      resourceRevision: 1,
      data: { projectId: pr2 },
    });
    const after = await w.approvals.decide(await w.manager.actor(), req.id, {
      decision: 'approve',
      resourceRevision: 1,
    });
    const second = after.steps[1]!;
    expect(second.status).toBe('active');
    expect(names(second.approvers.map((a) => a.membershipId))).toEqual(idsOf(pmPr2, pmOrg));
  });
});

describe('role approvers from the resource hook snapshot', () => {
  it('the snapshot scope wins over what the submitter typed', async () => {
    const res = new FakeResource();
    res.scope = { projectId: pr2 };
    w.hooks.register(res.hook('doc-scope-wins'));
    const req = await submitRole({ projectId: pr1 }, 'doc-scope-wins');
    expect(await firstStepApprovers(req.id)).toEqual(idsOf(pmPr2, pmOrg));
    const detail = await w.approvals.get(await w.requester.actor(), req.id);
    expect(detail.data).toMatchObject({ projectId: pr2 });
  });

  it("a snapshot without scope discards the submitter's claim (no self-chosen approvers)", async () => {
    const res = new FakeResource();
    w.hooks.register(res.hook('doc-scope-none'));
    const req = await submitRole({ projectId: pr1, workspaceId: ws1 }, 'doc-scope-none');
    expect(await firstStepApprovers(req.id)).toEqual(idsOf(pmOrg));
    const detail = await w.approvals.get(await w.requester.actor(), req.id);
    expect(detail.data).not.toHaveProperty('projectId');
    expect(detail.data).not.toHaveProperty('workspaceId');
  });

  it('the snapshot may give the scope through its data too, and a workspace-only scope works', async () => {
    const res = new FakeResource();
    res.data = { workspaceId: ws1 };
    w.hooks.register(res.hook('doc-scope-data'));
    const req = await submitRole({}, 'doc-scope-data');
    expect(await firstStepApprovers(req.id)).toEqual(idsOf(pmWs1, pmOrg));
  });
});
