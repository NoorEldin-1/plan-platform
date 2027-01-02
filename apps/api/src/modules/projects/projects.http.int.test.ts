import 'reflect-metadata';
import { withSystem } from '@plan/database';
import {
  crossTenantMatrix,
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type ActingClient,
  type MatrixResource,
} from '@plan/testing';
import { moveProject } from '../../testing/move-project.js';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';

// Task 2.1: the projects API against the real module stack and a real PostgreSQL (RLS enforced).

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface ErrBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    correlationId: string;
  };
}
const err = (res: { body: unknown }): ErrBody['error'] => (res.body as ErrBody).error;

interface Project {
  id: string;
  code: string;
  title: string;
  status: string;
  version: number;
  readOnly: boolean;
  visibility: string;
  budget: string | null;
  currency: string | null;
  createdFromTemplate: string | null;
  memberCount: number;
  owner: { membershipId: string };
  transitions: string[];
  capabilities: {
    update: boolean;
    archive: boolean;
    deliver: boolean;
    manageMembers: boolean;
    deleteFiles: boolean;
  };
  members: { membershipId: string; role: string; isOwner: boolean }[];
  phases: { id: string; name: string; position: number }[];
  milestones: {
    id: string;
    name: string;
    dueDate: string;
    phaseId: string | null;
    status: string;
    overdue: boolean;
    achievedAt: string | null;
  }[];
  deliverables: {
    id: string;
    name: string;
    required: boolean;
    status: string;
    completedAt: string | null;
    milestoneId: string | null;
  }[];
  summary: Record<string, number>;
  progress: { completed: number; eligible: number; ratio: number | null };
  deliveryBlockers: { code: string; count: number }[];
}
interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

let seq = 0;
const code = (): string =>
  `Z${String(++seq).padStart(3, '0')}${Math.floor(Math.random() * 9)}`.slice(0, 6);

const A = (): string => h.fx.orgA.id;
const ownerA = (): ActingClient => h.api.as(h.fx.orgA.users.owner, A());
const ownerB = (): ActingClient => h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id);
const as = (role: keyof TestOrg['roles'] | string, org = h.fx.orgA): ActingClient =>
  h.api.as(org.users[role as keyof typeof org.users], org.id);

function body(over: Record<string, unknown> = {}, org = h.fx.orgA): Record<string, unknown> {
  return {
    title: 'Website redesign',
    code: code(),
    ownerMembershipId: org.memberships.project_manager.id,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    ...over,
  };
}

/** Puts these people of organization A on the project (nobody sees a project they are not in). */
const team = (...roles: (keyof typeof h.fx.orgA.memberships)[]) => ({
  members: roles.map((r) => ({ membershipId: h.fx.orgA.memberships[r].id, role: 'contributor' })),
});

async function mk(
  over: Record<string, unknown> = {},
  api: ActingClient = ownerA(),
  org = h.fx.orgA,
): Promise<Project> {
  const res = await api.post<Project>('projects', body(over, org));
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const audit = (orgId: string, operation: string) =>
  withSystem(
    (tx) => tx.auditLog.findMany({ where: { operation }, orderBy: { createdAt: 'asc' } }),
    {
      db: h.systemDb,
      context: { orgId },
    },
  );
const outbox = (orgId: string, eventType: string) =>
  withSystem(
    (tx) => tx.outboxEvent.findMany({ where: { eventType }, orderBy: { createdAt: 'asc' } }),
    {
      db: h.systemDb,
      context: { orgId },
    },
  );

async function expectErr(
  res: { status: number; body: unknown; text: string },
  status: number,
  errorCode: string,
): Promise<ErrBody['error']> {
  expect(res.status, res.text).toBe(status);
  expect(err(res).code, res.text).toBe(errorCode);
  expect(typeof err(res).correlationId).toBe('string');
  return err(res);
}

const uuid0 = '00000000-0000-4000-8000-000000000000';

describe('401 / 400 / org selection', () => {
  const routes: [string, string][] = [
    ['GET', 'projects'],
    ['POST', 'projects'],
    ['GET', `projects/${uuid0}`],
    ['PATCH', `projects/${uuid0}`],
    ['POST', `projects/${uuid0}/transitions`],
    ['GET', `projects/${uuid0}/members`],
    ['POST', `projects/${uuid0}/phases`],
    ['POST', `projects/${uuid0}/milestones`],
    ['POST', `projects/${uuid0}/deliverables`],
    ['GET', 'project-templates'],
    ['POST', 'project-templates'],
    ['DELETE', `project-templates/${uuid0}`],
  ];

  it.each(routes)('%s /%s without a token is 401', async (method, path) => {
    const res = await h.api
      .anonymous(A())
      .request(method, path, { body: method === 'GET' ? undefined : {} });
    await expectUnauthorized(res);
    expect(err(res).code).toBe('UNAUTHENTICATED');
  });

  it('rejects an expired token with 401', async () => {
    const token = await h.issuer.mintExpired({
      sub: h.fx.orgA.users.owner.sub,
      email: h.fx.orgA.users.owner.email,
    });
    await expectUnauthorized(await h.api.withToken(token, A()).get('projects'));
  });

  it('needs a well-formed X-Org-Id (400) and a membership of that organization (403)', async () => {
    const owner = h.fx.orgA.users.owner;
    expect((await h.api.as(owner, null).get('projects')).status).toBe(400);
    expect((await h.api.as(owner, 'not-a-uuid').get('projects')).status).toBe(400);
    await expectForbidden(await h.api.as(owner, h.fx.orgB.id).get('projects'));
  });

  it('a suspended member is refused', async () => {
    const t = await h.freshOrg();
    const s = await t.addMember('owner', { status: 'suspended' });
    const res = await expectForbidden(await h.api.as(s.user, t.org.id).get('projects'));
    expect(err(res).code).toBe('MEMBERSHIP_SUSPENDED');
  });

  it('malformed path ids are 400 INVALID_ID', async () => {
    const o = ownerA();
    const cases: [string, string, unknown?][] = [
      ['GET', 'projects/nope'],
      ['PATCH', 'projects/nope', { title: 'x', expectedVersion: 1 }],
      ['POST', 'projects/nope/transitions', { to: 'active', expectedVersion: 1 }],
      ['GET', 'projects/nope/members'],
      ['PATCH', `projects/${uuid0}/members/nope`, { role: 'viewer' }],
      ['DELETE', `projects/${uuid0}/members/nope`],
      ['PATCH', `projects/${uuid0}/phases/nope`, { name: 'x' }],
      ['DELETE', `projects/${uuid0}/phases/nope`],
      ['PATCH', `projects/${uuid0}/milestones/nope`, { name: 'x' }],
      ['DELETE', `projects/${uuid0}/milestones/nope`],
      ['PATCH', `projects/${uuid0}/deliverables/nope`, { name: 'x' }],
      ['DELETE', `projects/${uuid0}/deliverables/nope`],
      ['DELETE', 'project-templates/nope'],
    ];
    for (const [method, path, b] of cases) {
      const res = await o.request(method, path, b === undefined ? {} : { body: b });
      await expectErr(res, 400, 'INVALID_ID');
    }
  });

  it('a malformed list cursor is 400', async () => {
    await expectErr(
      await ownerA().get('projects', { query: { cursor: 'garbage' } }),
      400,
      'INVALID_ID',
    );
  });
});

describe('POST /projects', () => {
  it('creates a blank Draft project owned by the chosen member, who becomes its manager', async () => {
    const p = await mk({
      titleAr: 'موقع',
      clientReference: 'PO-1',
      objective: 'Ship',
      scope: 'All pages',
    });
    expect(p).toMatchObject({
      status: 'draft',
      version: 1,
      readOnly: false,
      visibility: 'members',
      memberCount: 1,
      createdFromTemplate: null,
    });
    expect(p.owner.membershipId).toBe(h.fx.orgA.memberships.project_manager.id);
    expect(p.members).toEqual([
      expect.objectContaining({
        membershipId: h.fx.orgA.memberships.project_manager.id,
        role: 'manager',
        isOwner: true,
      }),
    ]);
    expect(p.phases).toEqual([]);
    expect(p.progress).toEqual({ completed: 0, eligible: 0, ratio: null });
    expect(p.transitions).toEqual(['active', 'archived']);
    const rows = (await audit(A(), 'project.create')).filter((a) => a.resourceId === p.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.outcome).toBe('success');
    expect((await outbox(A(), 'project.created')).some((e) => e.resourceId === p.id)).toBe(true);
  });

  it('keeps money exact and upper-cases the code', async () => {
    const c = code().toLowerCase();
    const p = await mk({ code: c, budget: '1234567.10', currency: 'EGP' });
    expect(p.code).toBe(c.toUpperCase());
    expect(p.budget).toBe('1234567.10');
    expect(p.currency).toBe('EGP');
    expect((await mk({ budget: '0.10', currency: 'USD' })).budget).toBe('0.10');
  });

  it('creates from a built-in template: phases, milestones (clamped) and deliverables', async () => {
    const p = await mk({
      templateKey: 'website',
      startDate: '2026-12-14',
      targetDate: '2027-01-10',
    });
    expect(p.createdFromTemplate).toBe('website');
    expect(p.phases.map((x) => x.name)).toEqual([
      'Discovery',
      'Design',
      'Development',
      'QA',
      'Launch',
    ]);
    expect(p.phases.map((x) => x.position)).toEqual([0, 1, 2, 3, 4]);
    // same due date after clamping: ties are broken by name
    expect(p.milestones.map((m) => m.name)).toEqual([
      'Design approved',
      'Public launch',
      'Staging ready',
    ]);
    // offsets 30/75/100 days from 2026-12-14 would be Jan 13 / Feb 27 / Mar 24: all clamped to the target date
    expect(p.milestones.map((m) => m.dueDate)).toEqual(['2027-01-10', '2027-01-10', '2027-01-10']);
    expect(p.milestones.every((m) => m.dueDate <= '2027-01-10')).toBe(true);
    expect(p.milestones.find((m) => m.name === 'Design approved')?.phaseId).toBe(p.phases[1]?.id);
    expect(p.deliverables).toHaveLength(3);
    expect(p.deliverables.every((d) => d.required && d.status === 'pending')).toBe(true);
    expect(p.summary).toMatchObject({
      milestonesTotal: 3,
      deliverablesRequired: 3,
      deliverablesRequiredDone: 0,
    });
    expect(p.deliveryBlockers).toEqual([{ code: 'REQUIRED_DELIVERABLES_OUTSTANDING', count: 3 }]);
  });

  it('creates from an organization template and lets explicit lists override the template', async () => {
    const tpl = await ownerA().post<{ id: string }>('project-templates', {
      name: `Own ${code()}`,
      definition: {
        phases: [{ name: 'One' }, { name: 'Two' }],
        milestones: [{ name: 'Half', offsetDays: 10, phaseIndex: 1 }],
        deliverables: [{ name: 'Doc', required: false }],
      },
    });
    expect(tpl.status).toBe(201);
    const p = await mk({ templateId: tpl.body.id });
    expect(p.createdFromTemplate).toBe(tpl.body.id);
    expect(p.phases.map((x) => x.name)).toEqual(['One', 'Two']);
    expect(p.milestones[0]).toMatchObject({ name: 'Half', dueDate: '2026-12-24' });
    expect(p.deliverables[0]).toMatchObject({ name: 'Doc', required: false });
    const override = await mk({
      templateId: tpl.body.id,
      phases: [{ name: 'Mine' }],
      milestones: [{ name: 'M', dueDate: '2027-01-02', phaseIndex: 0 }],
    });
    expect(override.phases.map((x) => x.name)).toEqual(['Mine']);
    expect(override.milestones.map((x) => x.name)).toEqual(['M']);
    expect(override.deliverables.map((x) => x.name)).toEqual(['Doc']);
  });

  it('adds the listed members; the owner always stays the manager', async () => {
    const f = h.fx.orgA;
    const p = await mk({
      members: [
        { membershipId: f.memberships.employee.id, role: 'contributor' },
        { membershipId: f.memberships.team_lead.id, role: 'reviewer' },
      ],
    });
    expect(p.memberCount).toBe(3);
    expect(p.members.find((m) => m.membershipId === f.memberships.team_lead.id)?.role).toBe(
      'reviewer',
    );
    expect(p.members[0]?.isOwner).toBe(true);
    // owner listed with another role: ignored, still manager
    const q = await mk({
      members: [{ membershipId: f.memberships.project_manager.id, role: 'viewer' }],
    });
    expect(q.members).toHaveLength(1);
    expect(q.members[0]?.role).toBe('manager');
  });

  it('422 with field errors for invalid bodies', async () => {
    const bad: [string, Record<string, unknown>, string][] = [
      ['missing title', { title: undefined }, 'title'],
      ['blank title', { title: '   ' }, 'title'],
      ['bad code', { code: '1x' }, 'code'],
      ['code too long', { code: 'ABCDEFG' }, 'code'],
      ['bad date', { startDate: '2026-13-01' }, 'startDate'],
      ['target before start', { targetDate: '2026-12-01' }, 'targetDate'],
      ['budget without currency', { budget: '10.00' }, 'currency'],
      ['currency without budget', { currency: 'EGP' }, 'budget'],
      ['float budget', { budget: 10.5, currency: 'EGP' }, 'budget'],
      ['negative budget', { budget: '-5', currency: 'EGP' }, 'budget'],
      ['three decimals', { budget: '1.005', currency: 'EGP' }, 'budget'],
      ['bad visibility', { visibility: 'public' }, 'visibility'],
      ['status is not settable', { status: 'active' }, '_'],
      ['organizationId is not settable', { organizationId: uuid0 }, '_'],
      ['both template selectors', { templateKey: 'website', templateId: uuid0 }, 'templateId'],
      [
        'milestone outside the dates',
        { milestones: [{ name: 'x', dueDate: '2030-01-01' }] },
        'milestones.0.dueDate',
      ],
      [
        'milestone without a phase',
        { milestones: [{ name: 'x', dueDate: '2027-01-01', phaseIndex: 0 }] },
        'milestones.0.phaseIndex',
      ],
      [
        'duplicate member',
        {
          members: [
            { membershipId: uuid0, role: 'viewer' },
            { membershipId: uuid0, role: 'viewer' },
          ],
        },
        'members.1.membershipId',
      ],
      ['non-uuid owner', { ownerMembershipId: 'x' }, 'ownerMembershipId'],
    ];
    for (const [name, over, field] of bad) {
      const res = await ownerA().post('projects', body(over));
      const e = await expectErr(res, 422, 'VALIDATION_FAILED');
      expect(Object.keys((e.details as { fields: object }).fields), name).toContain(field);
    }
  });

  it('422 REFERENCE_INVALID for owner, members, department, workspace and template that do not exist here', async () => {
    const f = h.fx.orgA;
    const fb = h.fx.orgB;
    const cases: [string, Record<string, unknown>, string][] = [
      ['unknown owner', { ownerMembershipId: uuid0 }, 'ownerMembershipId'],
      [
        'owner of another organization',
        { ownerMembershipId: fb.memberships.owner.id },
        'ownerMembershipId',
      ],
      [
        'member of another organization',
        { members: [{ membershipId: fb.memberships.employee.id, role: 'viewer' }] },
        'members',
      ],
      ['department of another organization', { departmentId: fb.department.id }, 'departmentId'],
      ['unknown department', { departmentId: uuid0 }, 'departmentId'],
      ['workspace of another organization', { workspaceId: fb.workspace.id }, 'workspaceId'],
      ['unknown built-in template', { templateKey: 'nope' }, 'templateKey'],
      ['unknown template id', { templateId: uuid0 }, 'templateId'],
    ];
    for (const [name, over, field] of cases) {
      const e = await expectErr(
        await ownerA().post('projects', body(over, f)),
        422,
        'REFERENCE_INVALID',
      );
      expect(e.details?.field, name).toBe(field);
    }
    const t = await ownerB().post<{ id: string }>('project-templates', {
      name: `B ${code()}`,
      definition: {},
    });
    expect((await ownerA().post('projects', body({ templateId: t.body.id }))).status).toBe(422);
  });

  it('422 when the owner is a suspended member', async () => {
    const t = await h.freshOrg();
    const s = await t.addMember('employee', { status: 'suspended' });
    const res = await h.api.as(t.owner.user, t.org.id).post('projects', {
      title: 'x',
      code: 'SUSP',
      ownerMembershipId: s.membership.id,
      startDate: '2026-12-14',
      targetDate: '2026-12-15',
    });
    await expectErr(res, 422, 'REFERENCE_INVALID');
  });

  it('409 when the code is taken in this organization (case-insensitive), free in another', async () => {
    const c = code();
    await mk({ code: c });
    const e = await expectErr(
      await ownerA().post('projects', body({ code: c.toLowerCase() })),
      409,
      'PROJECT_CODE_TAKEN',
    );
    expect(e.details).toEqual({ code: c });
    const other = await ownerB().post('projects', body({ code: c }, h.fx.orgB));
    expect(other.status).toBe(201);
  });

  it('two simultaneous creations with the same code: one wins, the other is 409', async () => {
    const c = code();
    const results = await Promise.all([
      ownerA().post('projects', body({ code: c })),
      ownerA().post('projects', body({ code: c })),
      ownerA().post('projects', body({ code: c })),
    ]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 201))
      await expectErr(r, 409, 'PROJECT_CODE_TAKEN');
  });

  it('403 without project.create where the project would live', async () => {
    for (const role of ['employee', 'project_manager', 'team_lead', 'executive']) {
      await expectForbidden(await as(role).post('projects', body()));
    }
    const t = await h.freshOrg();
    const d1 = await h.factories.department(t.org.id);
    const d2 = await h.factories.department(t.org.id);
    const dm = await t.addMember('department_manager', {
      scope: { type: 'department', id: d1.id },
    });
    const api = h.api.as(dm.user, t.org.id);
    const mine = {
      title: 'x',
      ownerMembershipId: dm.membership.id,
      startDate: '2026-12-14',
      targetDate: '2026-12-15',
    };
    expect((await api.post('projects', { ...mine, code: 'DM1', departmentId: d1.id })).status).toBe(
      201,
    );
    await expectForbidden(
      await api.post('projects', { ...mine, code: 'DM2', departmentId: d2.id }),
    );
    await expectForbidden(await api.post('projects', { ...mine, code: 'DM3' })); // no department = organization level
  });

  it('a client member cannot use the projects API at all', async () => {
    const t = await h.freshOrg();
    const c = await t.addMember('client');
    const api = h.api.as(c.user, t.org.id);
    await expectForbidden(await api.get('projects'));
    await expectForbidden(await api.post('projects', { title: 'x' }));
  });
});

describe('GET /projects and GET /projects/:id', () => {
  it('lists with cursor pagination and hides archived projects by default', async () => {
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    const mkIn = (c: string, extra = {}) =>
      api.post<Project>('projects', {
        title: `P ${c}`,
        code: c,
        ownerMembershipId: t.owner.membership.id,
        startDate: '2026-12-14',
        targetDate: '2027-01-01',
        ...extra,
      });
    const ids: string[] = [];
    for (const c of ['LA1', 'LA2', 'LA3', 'LA4', 'LA5']) ids.push((await mkIn(c)).body.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res: { body: Page<Project> } = await api.get<Page<Project>>('projects', {
        query: { limit: 2, ...(cursor ? { cursor } : {}) },
      });
      seen.push(...res.body.items.map((i) => i.id));
      cursor = res.body.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(ids);
    await moveProject(api, ids[0]!, 'archived');
    const open = await api.get<Page<Project>>('projects', { query: { limit: 50 } });
    expect(open.body.items.map((i) => i.id)).not.toContain(ids[0]);
    const all = await api.get<Page<Project>>('projects', { query: { status: 'all', limit: 50 } });
    expect(all.body.items.map((i) => i.id)).toContain(ids[0]);
    const arch = await api.get<Page<Project>>('projects', { query: { status: 'archived' } });
    expect(arch.body.items.map((i) => i.id)).toEqual([ids[0]]);
  });

  it('filters by status, search text, owner and department', async () => {
    const t = await h.freshOrg();
    const dept = await h.factories.department(t.org.id);
    const other = await t.addMember('project_manager');
    const api = h.api.as(t.owner.user, t.org.id);
    const create = (c: string, over: Record<string, unknown>) =>
      api.post<Project>('projects', {
        title: c,
        code: c,
        ownerMembershipId: t.owner.membership.id,
        startDate: '2026-12-14',
        targetDate: '2027-01-01',
        ...over,
      });
    const p1 = (await create('FIL1', { title: 'Alpha launch', clientReference: 'Acme PO' })).body;
    const p2 = (
      await create('FIL2', { departmentId: dept.id, ownerMembershipId: other.membership.id })
    ).body;
    await moveProject(api, p1.id, 'active');
    const ids = async (q: Record<string, string>) =>
      (await api.get<Page<Project>>('projects', { query: q })).body.items.map((i) => i.id);
    expect(await ids({ status: 'active' })).toEqual([p1.id]);
    expect(await ids({ status: 'draft' })).toEqual([p2.id]);
    expect(await ids({ q: 'alpha' })).toEqual([p1.id]);
    expect(await ids({ q: 'acme' })).toEqual([p1.id]);
    expect(await ids({ q: 'fil2' })).toEqual([p2.id]);
    expect(await ids({ ownerMembershipId: other.membership.id })).toEqual([p2.id]);
    expect(await ids({ departmentId: dept.id })).toEqual([p2.id]);
  });

  it('422 for an unknown status filter or a bad limit', async () => {
    await expectErr(
      await ownerA().get('projects', { query: { status: 'nope' } }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await ownerA().get('projects', { query: { limit: 0 } }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await ownerA().get('projects', { query: { limit: 101 } }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('a project is visible to its owner, its members and organization owners only', async () => {
    const f = h.fx.orgA;
    const hidden = await mk({ visibility: 'members' });
    const open = await mk({ visibility: 'org' }); // the stored visibility opens nothing
    const withMember = await mk({
      members: [{ membershipId: f.memberships.employee.id, role: 'viewer' }],
    });
    const emp = as('employee');
    const list = (
      await emp.get<Page<Project>>('projects', { query: { limit: 100 } })
    ).body.items.map((i) => i.id);
    expect(list).not.toContain(open.id);
    expect(list).toContain(withMember.id);
    expect(list).not.toContain(hidden.id);
    await expectNotFound(await emp.get(`projects/${hidden.id}`));
    await expectNotFound(await emp.get(`projects/${open.id}`));
    expect((await emp.get(`projects/${withMember.id}`)).status).toBe(200);
    expect((await as('project_manager').get(`projects/${hidden.id}`)).status).toBe(200);
    expect((await ownerA().get(`projects/${hidden.id}`)).status).toBe(200);
    for (const role of ['executive', 'department_manager'])
      await expectNotFound(await as(role).get(`projects/${hidden.id}`));
    // an invisible project looks exactly like a missing one
    const missing = await emp.get(`projects/${uuid0}`);
    expect(err(await emp.get(`projects/${hidden.id}`)).code).toBe(err(missing).code);
  });

  it('403 without project.read anywhere', async () => {
    const t = await h.freshOrg();
    const none = await t.addMember('publisher'); // has project.read: sanity opposite below
    expect((await h.api.as(none.user, t.org.id).get('projects')).status).toBe(200);
    await h.factories.role(t.org.id, {
      key: 'nothing',
      name: 'Nothing',
      permissions: ['task.read'],
    });
    const nobody = await t.addMember('nothing');
    await expectForbidden(await h.api.as(nobody.user, t.org.id).get('projects'));
    await expectForbidden(await h.api.as(nobody.user, t.org.id).get(`projects/${uuid0}`));
  });

  it('detail shows summary, progress (empty denominator), blockers and what the caller may do', async () => {
    const p = await mk({ templateKey: 'campaign', ...team('employee') });
    const owner = (await ownerA().get<Project>(`projects/${p.id}`)).body;
    expect(owner.capabilities).toEqual({
      update: true,
      archive: true,
      deliver: true,
      manageMembers: true,
      deleteFiles: true,
    });
    expect(owner.transitions).toEqual(['active', 'archived']);
    expect(owner.progress.ratio).toBeNull();
    expect(owner.summary.milestonesTotal).toBe(3);
    const emp = (await as('employee').get<Project>(`projects/${p.id}`)).body;
    expect(emp.capabilities).toEqual({
      update: false,
      archive: false,
      deliver: false,
      manageMembers: false,
      deleteFiles: false,
    });
    expect(emp.transitions).toEqual([]);
    const pm = (await as('project_manager').get<Project>(`projects/${p.id}`)).body;
    expect(pm.transitions).toEqual(['active', 'archived']); // the project is theirs
  });

  it('reports overdue milestones', async () => {
    const p = await mk({ startDate: '2020-01-01', targetDate: '2030-01-01' });
    const m = await ownerA().post<{ id: string }>(`projects/${p.id}/milestones`, {
      name: 'Old',
      dueDate: '2020-02-01',
    });
    const detail = (await ownerA().get<Project>(`projects/${p.id}`)).body;
    expect(detail.summary.milestonesOverdue).toBe(1);
    expect(detail.milestones[0]?.overdue).toBe(true);
    await ownerA().patch(`projects/${p.id}/milestones/${m.body.id}`, { status: 'achieved' });
    expect((await ownerA().get<Project>(`projects/${p.id}`)).body.summary.milestonesOverdue).toBe(
      0,
    );
  });

  it('404 for a missing project; project-scoped grants cover exactly one project', async () => {
    await expectNotFound(await ownerA().get(`projects/${uuid0}`));
    const t = await h.freshOrg();
    const api = h.api.as(t.owner.user, t.org.id);
    const mkP = async (c: string) =>
      (
        await api.post<Project>('projects', {
          title: c,
          code: c,
          ownerMembershipId: t.owner.membership.id,
          startDate: '2026-12-14',
          targetDate: '2027-01-01',
          visibility: 'org',
        })
      ).body;
    const p1 = await mkP('SCP1');
    const p2 = await mkP('SCP2');
    const emp = await t.addMember('project_manager', { scope: { type: 'project', id: p1.id } });
    const mine = h.api.as(emp.user, t.org.id);
    expect((await mine.get(`projects/${p1.id}`)).status).toBe(200);
    await expectNotFound(await mine.get(`projects/${p2.id}`));
    expect((await mine.get<Page<Project>>('projects')).body.items.map((i) => i.id)).toEqual([
      p1.id,
    ]);
    expect(
      (await mine.patch(`projects/${p1.id}`, { title: 'Renamed', expectedVersion: 1 })).status,
    ).toBe(200);
    await expectNotFound(
      await mine.patch(`projects/${p2.id}`, { title: 'Nope', expectedVersion: 1 }),
    );
  });
});

describe('DELETE /projects/:id', () => {
  it('hides the project from everyone, keeps an audit row and works on an archived one', async () => {
    const p = await mk(team('employee', 'department_manager'));
    expect((await as('employee').delete(`projects/${p.id}`)).status).toBe(403);
    // a wide role is not enough, even for a member
    expect((await as('department_manager').delete(`projects/${p.id}`)).status).toBe(403);
    expect((await ownerA().delete(`projects/${p.id}`)).status).toBe(204);
    expect((await ownerA().get(`projects/${p.id}`)).status).toBe(404);
    const all = await ownerA().get<{ items: { id: string }[] }>(`projects?status=all&q=${p.code}`);
    expect(all.body.items.map((x) => x.id)).not.toContain(p.id);
    expect((await ownerA().delete(`projects/${p.id}`)).status).toBe(404);
    expect((await audit(A(), 'project.delete')).some((x) => x.resourceId === p.id)).toBe(true);

    const q = await mk();
    expect((await moveProject(ownerA(), q.id, 'archived')).status).toBe(200);
    expect((await ownerA().delete(`projects/${q.id}`)).status).toBe(204);
    expect((await ownerA().get(`projects/${q.id}`)).status).toBe(404);
  });
});

describe('the owner and managers of a project', () => {
  it('see and run their own project, budget included, and gain nothing outside it', async () => {
    const t = await h.freshOrg();
    const member = await t.addMember('employee');
    const boss = h.api.as(t.owner.user, t.org.id);
    const me = h.api.as(member.user, t.org.id);
    const add = async (projectCode: string) =>
      (
        await boss.post<Project>('projects', {
          title: projectCode,
          code: projectCode,
          ownerMembershipId: t.owner.membership.id,
          startDate: '2026-12-14',
          targetDate: '2026-12-31',
        })
      ).body;
    const mine = await add('MINE');
    const other = await add('OTHER');
    expect((await me.get(`projects/${mine.id}/budget`)).status).toBe(403);

    // The new owner must be a member of this organization.
    await expectErr(
      await boss.patch(`projects/${mine.id}`, { ownerMembershipId: uuid0, expectedVersion: 1 }),
      422,
      'REFERENCE_INVALID',
    );
    const moved = await boss.patch<Project>(`projects/${mine.id}`, {
      ownerMembershipId: member.membership.id,
      expectedVersion: 1,
    });
    expect(moved.status, moved.text).toBe(200);
    expect(moved.body.owner.membershipId).toBe(member.membership.id);

    expect((await me.get(`projects/${mine.id}/budget`)).status).toBe(200);
    expect(
      (await me.patch(`projects/${mine.id}`, { title: 'Mine', expectedVersion: 2 })).status,
    ).toBe(200);
    expect((await me.get(`projects/${other.id}`)).status).toBe(404);
    expect((await me.get(`projects/${other.id}/budget`)).status).toBe(404);
    expect((await me.delete(`projects/${other.id}`)).status).toBe(404);
    expect((await me.delete(`projects/${mine.id}`)).status).toBeLessThan(300);
  });
});

describe('PATCH /projects/:id', () => {
  it('updates fields, bumps the version and writes audit + event', async () => {
    const p = await mk({ budget: '10.00', currency: 'EGP' });
    const res = await ownerA().patch<Project>(`projects/${p.id}`, {
      title: 'New title',
      titleAr: 'عنوان',
      objective: 'Obj',
      visibility: 'org',
      budget: '99.99',
      targetDate: '2027-06-30',
      expectedVersion: 1,
    });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      title: 'New title',
      version: 2,
      visibility: 'org',
      budget: '99.99',
      currency: 'EGP',
    });
    const a = (await audit(A(), 'project.update')).filter((x) => x.resourceId === p.id);
    expect(a).toHaveLength(1);
    expect((a[0]?.summary as { fields: string[] }).fields).toContain('budget');
    expect((await outbox(A(), 'project.updated')).some((e) => e.resourceId === p.id)).toBe(true);
    // clearing the budget clears the currency too
    const cleared = await ownerA().patch<Project>(`projects/${p.id}`, {
      budget: null,
      currency: null,
      expectedVersion: 2,
    });
    expect(cleared.body).toMatchObject({ budget: null, currency: null, version: 3 });
  });

  it('409 STALE_VERSION when the project changed since it was read', async () => {
    const p = await mk();
    expect(
      (await ownerA().patch(`projects/${p.id}`, { title: 'A', expectedVersion: 1 })).status,
    ).toBe(200);
    await expectErr(
      await ownerA().patch(`projects/${p.id}`, { title: 'B', expectedVersion: 1 }),
      409,
      'STALE_VERSION',
    );
  });

  it('two simultaneous updates with the same version: exactly one wins', async () => {
    const p = await mk();
    const rs = await Promise.all(
      ['x', 'y', 'z'].map((t) =>
        ownerA().patch(`projects/${p.id}`, { title: t, expectedVersion: 1 }),
      ),
    );
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of rs.filter((x) => x.status !== 200)) await expectErr(r, 409, 'STALE_VERSION');
  });

  it('422 for empty / forbidden / inconsistent changes', async () => {
    const p = await mk({ budget: '5.00', currency: 'EGP' });
    const patch = (b: Record<string, unknown>) =>
      ownerA().patch(`projects/${p.id}`, { expectedVersion: 1, ...b });
    for (const [name, b] of [
      ['no change', {}],
      ['code is immutable', { code: 'NEWC' }],
      ['status goes through transitions', { status: 'active' }],
      ['target before start', { targetDate: '2026-01-01' }],
      ['budget without currency left over', { currency: null }],
      ['bad money', { budget: 'abc' }],
      ['bad visibility', { visibility: 'x' }],
    ] as const) {
      const res = await patch(b);
      expect(res.status, name).toBe(422);
      expect(err(res).code, name).toBe('VALIDATION_FAILED');
    }
    expect((await ownerA().patch(`projects/${p.id}`, { title: 'x' })).status).toBe(422); // version is required
  });

  it('422 REFERENCE_INVALID for a foreign department or workspace', async () => {
    const p = await mk();
    for (const [field, v] of [
      ['departmentId', h.fx.orgB.department.id],
      ['workspaceId', h.fx.orgB.workspace.id],
    ] as const) {
      const e = await expectErr(
        await ownerA().patch(`projects/${p.id}`, { [field]: v, expectedVersion: 1 }),
        422,
        'REFERENCE_INVALID',
      );
      expect(e.details?.field).toBe(field);
    }
  });

  it('403 when the caller may read but not update; 404 when the project is invisible', async () => {
    const p = await mk(team('employee', 'team_lead'));
    await expectForbidden(
      await as('employee').patch(`projects/${p.id}`, { title: 'x', expectedVersion: 1 }),
    );
    await expectForbidden(
      await as('team_lead').patch(`projects/${p.id}`, { title: 'x', expectedVersion: 1 }),
    );
    const hidden = await mk({ visibility: 'members' });
    await expectForbidden(
      await as('employee').patch(`projects/${hidden.id}`, { title: 'x', expectedVersion: 1 }),
    ); // guard: no update anywhere
    const t = await h.freshOrg();
    const d1 = await h.factories.department(t.org.id);
    const d2 = await h.factories.department(t.org.id);
    const dm = await t.addMember('department_manager', {
      scope: { type: 'department', id: d1.id },
    });
    const api = h.api.as(t.owner.user, t.org.id);
    const inD2 = (
      await api.post<Project>('projects', {
        title: 'x',
        code: 'IND2',
        departmentId: d2.id,
        ownerMembershipId: t.owner.membership.id,
        startDate: '2026-12-14',
        targetDate: '2026-12-15',
      })
    ).body;
    const inD1 = (
      await api.post<Project>('projects', {
        title: 'x',
        code: 'IND1',
        departmentId: d1.id,
        ownerMembershipId: t.owner.membership.id,
        startDate: '2026-12-14',
        targetDate: '2026-12-15',
      })
    ).body;
    const dmApi = h.api.as(dm.user, t.org.id);
    await expectNotFound(
      await dmApi.patch(`projects/${inD2.id}`, { title: 'x', expectedVersion: 1 }),
    );
    // managing the department opens nothing in its projects; managing the project opens all of its details
    await expectNotFound(
      await dmApi.patch(`projects/${inD1.id}`, { title: 'x', expectedVersion: 1 }),
    );
    await api.post(`projects/${inD1.id}/members`, {
      membershipId: dm.membership.id,
      role: 'manager',
    });
    const moved = await dmApi.patch(`projects/${inD1.id}`, {
      title: 'ok',
      departmentId: null,
      expectedVersion: 1,
    });
    expect(moved.status, moved.text).toBe(200);
  });

  it('404 for unknown projects', async () => {
    await expectNotFound(
      await ownerA().patch(`projects/${uuid0}`, { title: 'x', expectedVersion: 1 }),
    );
  });
});

describe('POST /projects/:id/transitions', () => {
  const go = (id: string, to: string, extra: Record<string, unknown> = {}, api = ownerA()) =>
    moveProject<Project>(api, id, to, extra);

  it('walks the whole lifecycle and audits every step', async () => {
    const p = await mk();
    const steps: [string, string][] = [
      ['active', 'project.transition'],
      ['on_hold', 'project.transition'],
      ['active', 'project.transition'],
      ['delivered', 'project.transition'],
      ['archived', 'project.archive'],
      ['active', 'project.restore'],
    ];
    for (const [to, op] of steps) {
      const res = await go(p.id, to, { reason: `to ${to}` });
      expect(res.status, `${to}: ${res.text}`).toBe(200);
      expect(res.body.status).toBe(to);
      expect(res.body.readOnly).toBe(to === 'archived');
      expect(
        (await audit(A(), op)).some(
          (a) =>
            a.resourceId === p.id &&
            (a.summary as { after: { status: string } }).after.status === to,
        ),
      ).toBe(true);
    }
    const events = (await outbox(A(), 'project.status_changed')).filter(
      (e) => e.resourceId === p.id,
    );
    expect(events).toHaveLength(6);
    expect(events[0]?.payload).toMatchObject({ from: 'draft', to: 'active', reason: 'to active' });
    const detail = (await ownerA().get<Project>(`projects/${p.id}`)).body;
    expect(detail.version).toBe(7);
  });

  it('archiving sets archivedAt and restoring clears it', async () => {
    const p = await mk();
    const a = await go(p.id, 'archived');
    expect((a.body as unknown as { archivedAt: string }).archivedAt).toBeTruthy();
    const r = await go(p.id, 'active');
    expect((r.body as unknown as { archivedAt: string | null }).archivedAt).toBeNull();
  });

  it('409 ILLEGAL_TRANSITION lists what is allowed', async () => {
    const p = await mk();
    const e = await expectErr(await go(p.id, 'delivered'), 409, 'ILLEGAL_TRANSITION');
    expect(e.details).toEqual({ from: 'draft', to: 'delivered', allowed: ['active', 'archived'] });
    await expectErr(await go(p.id, 'draft'), 409, 'ILLEGAL_TRANSITION');
    await expectErr(await go(p.id, 'on_hold'), 409, 'ILLEGAL_TRANSITION');
    await go(p.id, 'active');
    await expectErr(await go(p.id, 'active'), 409, 'ILLEGAL_TRANSITION');
  });

  it('422 for an unknown target state or extra fields', async () => {
    const p = await mk();
    await expectErr(await go(p.id, 'paused'), 422, 'VALIDATION_FAILED');
    await expectErr(
      await ownerA().post(`projects/${p.id}/transitions`, {}),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(await go(p.id, 'active', { extra: 1 }), 422, 'VALIDATION_FAILED');
    await expectErr(await go(p.id, 'active', { expectedVersion: 0 }), 422, 'VALIDATION_FAILED');
  });

  it('a transition without expectedVersion is refused', async () => {
    const p = await mk();
    await expectErr(
      await ownerA().post(`projects/${p.id}/transitions`, { to: 'active' }),
      422,
      'VALIDATION_FAILED',
    );
    expect((await ownerA().get<Project>(`projects/${p.id}`)).body.status).toBe('draft');
  });

  it('409 STALE_VERSION when expectedVersion no longer matches', async () => {
    const p = await mk();
    await go(p.id, 'active');
    await expectErr(await go(p.id, 'on_hold', { expectedVersion: 1 }), 409, 'STALE_VERSION');
    expect((await go(p.id, 'on_hold', { expectedVersion: 2 })).status).toBe(200);
  });

  it('two conflicting simultaneous transitions: exactly one wins', async () => {
    const p = await mk();
    await go(p.id, 'active');
    const seen = { expectedVersion: 2 };
    const rs = await Promise.all([
      go(p.id, 'on_hold', seen),
      go(p.id, 'archived', seen),
      go(p.id, 'on_hold', seen),
    ]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of rs.filter((x) => x.status !== 200)) expect([409]).toContain(r.status);
  });

  it('delivery is blocked (422) while a required deliverable is outstanding, optional ones do not block', async () => {
    const p = await mk({
      deliverables: [
        { name: 'Must', required: true },
        { name: 'Nice', required: false },
      ],
    });
    await go(p.id, 'active');
    const e = await expectErr(await go(p.id, 'delivered'), 422, 'DELIVERY_GATES_NOT_MET');
    expect(e.details).toEqual({
      blockers: [{ code: 'REQUIRED_DELIVERABLES_OUTSTANDING', count: 1 }],
    });
    const must = (await ownerA().get<Project>(`projects/${p.id}`)).body.deliverables.find(
      (d) => d.required,
    )!;
    await ownerA().patch(`projects/${p.id}/deliverables/${must.id}`, { status: 'done' });
    const ok = await go(p.id, 'delivered');
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body.status).toBe('delivered');
  });

  it('status changes belong to the project owner, its managers and organization owners', async () => {
    const p = await mk(team('employee', 'team_lead', 'department_manager'));
    expect((await go(p.id, 'active', {}, as('project_manager'))).status).toBe(200);
    expect((await go(p.id, 'on_hold', {}, as('project_manager'))).status).toBe(200);
    for (const role of ['team_lead', 'employee', 'department_manager'])
      await expectForbidden(await go(p.id, 'active', {}, as(role)));
    expect((await go(p.id, 'archived', {}, as('project_manager'))).status).toBe(200);
    await expectForbidden(await go(p.id, 'active', {}, as('department_manager')));
    expect((await go(p.id, 'active', {}, as('project_manager'))).status).toBe(200);
  });

  it('people outside the project cannot add or change anything in it, whatever their role is', async () => {
    const p = await mk({ visibility: 'org' });
    const dm = as('department_manager');
    const task = await ownerA().post<{ id: string; version: number }>(`projects/${p.id}/tasks`, {
      title: 'Inside',
    });
    expect(task.status, task.text).toBe(201);
    const risk = { title: 'R', probability: 'low', impact: 'low' };
    for (const res of [
      await dm.post(`projects/${p.id}/tasks`, { title: 'Outside' }),
      await dm.patch(`tasks/${task.body.id}`, { title: 'x', expectedVersion: task.body.version }),
      await dm.post(`projects/${p.id}/phases`, { name: 'x' }),
      await dm.patch(`projects/${p.id}`, { title: 'x', expectedVersion: 1 }),
      await dm.delete(`projects/${p.id}`),
      await dm.delete(`tasks/${task.body.id}`, { query: { expectedVersion: task.body.version } }),
    ])
      expect(res.status, res.text).toBe(404);
    expect([404, 422]).toContain((await dm.post(`projects/${p.id}/risks`, risk)).status);
  });

  it('404 for a missing project and for one the caller may not see', async () => {
    await expectNotFound(await go(uuid0, 'active'));
    const t = await h.freshOrg();
    await h.factories.role(t.org.id, {
      key: 'editor',
      name: 'Editor',
      permissions: ['project.read', 'project.update'],
    });
    const editor = await t.addMember('editor');
    const owner = h.api.as(t.owner.user, t.org.id);
    const hidden = (
      await owner.post<Project>('projects', {
        title: 'x',
        code: 'HID1',
        ownerMembershipId: t.owner.membership.id,
        startDate: '2026-12-14',
        targetDate: '2026-12-15',
      })
    ).body;
    const ed = h.api.as(editor.user, t.org.id);
    await expectNotFound(await go(hidden.id, 'active', {}, ed));
    await expectNotFound(
      await ed.patch(`projects/${hidden.id}`, { title: 'x', expectedVersion: 1 }),
    );
    await expectNotFound(await ed.post(`projects/${hidden.id}/phases`, { name: 'x' }));
    // once the editor is a project member it is visible, but only its managers run it
    await owner.post(`projects/${hidden.id}/members`, {
      membershipId: editor.membership.id,
      role: 'contributor',
    });
    await expectForbidden(await go(hidden.id, 'active', {}, ed));
    await owner.patch(`projects/${hidden.id}/members/${editor.membership.id}`, { role: 'manager' });
    expect((await go(hidden.id, 'active', {}, ed)).status).toBe(200);
  });
});

describe('archive is read-only', () => {
  async function archived(): Promise<{
    p: Project;
    phase: string;
    milestone: string;
    deliverable: string;
  }> {
    const p = await mk({
      members: [{ membershipId: h.fx.orgA.memberships.employee.id, role: 'viewer' }],
      phases: [{ name: 'Ph' }],
      milestones: [{ name: 'Ms', dueDate: '2027-01-01' }],
      deliverables: [{ name: 'Dl' }],
    });
    const d = (await ownerA().get<Project>(`projects/${p.id}`)).body;
    await moveProject(ownerA(), p.id, 'archived');
    return {
      p,
      phase: d.phases[0]!.id,
      milestone: d.milestones[0]!.id,
      deliverable: d.deliverables[0]!.id,
    };
  }

  it('refuses every write with 409 PROJECT_ARCHIVED but still serves reads', async () => {
    const { p, phase, milestone, deliverable } = await archived();
    const o = ownerA();
    const emp = h.fx.orgA.memberships.employee.id;
    const writes: [string, string, unknown?][] = [
      ['PATCH', `projects/${p.id}`, { title: 'x', expectedVersion: 2 }],
      [
        'POST',
        `projects/${p.id}/members`,
        { membershipId: h.fx.orgA.memberships.team_lead.id, role: 'viewer' },
      ],
      ['PATCH', `projects/${p.id}/members/${emp}`, { role: 'reviewer' }],
      ['DELETE', `projects/${p.id}/members/${emp}`],
      ['POST', `projects/${p.id}/phases`, { name: 'x' }],
      ['PATCH', `projects/${p.id}/phases/${phase}`, { name: 'x' }],
      ['DELETE', `projects/${p.id}/phases/${phase}`],
      ['POST', `projects/${p.id}/milestones`, { name: 'x', dueDate: '2027-01-01' }],
      ['PATCH', `projects/${p.id}/milestones/${milestone}`, { status: 'achieved' }],
      ['DELETE', `projects/${p.id}/milestones/${milestone}`],
      ['POST', `projects/${p.id}/deliverables`, { name: 'x' }],
      ['PATCH', `projects/${p.id}/deliverables/${deliverable}`, { status: 'done' }],
      ['DELETE', `projects/${p.id}/deliverables/${deliverable}`],
    ];
    for (const [method, path, b] of writes) {
      const res = await o.request(method, path, b === undefined ? {} : { body: b });
      await expectErr(res, 409, 'PROJECT_ARCHIVED');
    }
    const detail = await o.get<Project>(`projects/${p.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ status: 'archived', readOnly: true });
    expect(detail.body.phases).toHaveLength(1);
    expect((await o.get(`projects/${p.id}/members`)).status).toBe(200);
  });

  it('restoring makes the project writable again', async () => {
    const { p } = await archived();
    expect((await moveProject(ownerA(), p.id, 'active')).status).toBe(200);
    expect((await ownerA().post(`projects/${p.id}/phases`, { name: 'again' })).status).toBe(201);
  });

  it('the database refuses the write even if the API check were bypassed', async () => {
    const { p, phase } = await archived();
    await expect(
      withSystem(
        (tx) => tx.projectPhase.update({ where: { id: phase }, data: { name: 'sneaky' } }),
        {
          db: h.systemDb,
          context: { orgId: A() },
        },
      ),
    ).rejects.toThrow(/archived and read-only/);
    await expect(
      withSystem((tx) => tx.project.update({ where: { id: p.id }, data: { title: 'sneaky' } }), {
        db: h.systemDb,
        context: { orgId: A() },
      }),
    ).rejects.toThrow(/archived and read-only/);
  });
});

describe('members', () => {
  it('lists, adds, changes the role of and removes members, with audit', async () => {
    const f = h.fx.orgA;
    const p = await mk();
    const o = ownerA();
    const add = await o.post<{ membershipId: string; role: string; displayName: string }>(
      `projects/${p.id}/members`,
      {
        membershipId: f.memberships.employee.id,
        role: 'contributor',
      },
    );
    expect(add.status, add.text).toBe(201);
    expect(add.body).toMatchObject({
      membershipId: f.memberships.employee.id,
      role: 'contributor',
    });
    const list = (
      await o.get<{ membershipId: string; isOwner: boolean }[]>(`projects/${p.id}/members`)
    ).body;
    expect(list.map((m) => m.membershipId)).toEqual([
      f.memberships.project_manager.id,
      f.memberships.employee.id,
    ]);
    expect(list[0]?.isOwner).toBe(true);
    const upd = await o.patch<{ role: string }>(
      `projects/${p.id}/members/${f.memberships.employee.id}`,
      { role: 'reviewer' },
    );
    expect(upd.body.role).toBe('reviewer');
    expect((await o.delete(`projects/${p.id}/members/${f.memberships.employee.id}`)).status).toBe(
      204,
    );
    expect((await o.get<unknown[]>(`projects/${p.id}/members`)).body).toHaveLength(1);
    for (const op of ['project.member.add', 'project.member.update', 'project.member.remove']) {
      expect(
        (await audit(A(), op)).some((a) => a.resourceId === p.id),
        op,
      ).toBe(true);
    }
    expect((await outbox(A(), 'project.member_added')).some((e) => e.resourceId === p.id)).toBe(
      true,
    );
  });

  it('409 when already a member; 409 OWNER_LOCKED for the owner; 404 for a non-member', async () => {
    const f = h.fx.orgA;
    const p = await mk({ members: [{ membershipId: f.memberships.employee.id, role: 'viewer' }] });
    const o = ownerA();
    await expectErr(
      await o.post(`projects/${p.id}/members`, {
        membershipId: f.memberships.employee.id,
        role: 'viewer',
      }),
      409,
      'ALREADY_PROJECT_MEMBER',
    );
    await expectErr(
      await o.post(`projects/${p.id}/members`, {
        membershipId: f.memberships.project_manager.id,
        role: 'viewer',
      }),
      409,
      'ALREADY_PROJECT_MEMBER',
    );
    await expectErr(
      await o.patch(`projects/${p.id}/members/${f.memberships.project_manager.id}`, {
        role: 'viewer',
      }),
      409,
      'PROJECT_OWNER_LOCKED',
    );
    await expectErr(
      await o.delete(`projects/${p.id}/members/${f.memberships.project_manager.id}`),
      409,
      'PROJECT_OWNER_LOCKED',
    );
    await expectNotFound(
      await o.patch(`projects/${p.id}/members/${f.memberships.team_lead.id}`, { role: 'viewer' }),
    );
    await expectNotFound(await o.delete(`projects/${p.id}/members/${f.memberships.team_lead.id}`));
  });

  it('simultaneous duplicate adds: one 201, the rest 409', async () => {
    const p = await mk();
    const body2 = { membershipId: h.fx.orgA.memberships.team_lead.id, role: 'reviewer' };
    const rs = await Promise.all(
      [1, 2, 3].map(() => ownerA().post(`projects/${p.id}/members`, body2)),
    );
    expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of rs.filter((x) => x.status !== 201))
      await expectErr(r, 409, 'ALREADY_PROJECT_MEMBER');
  });

  it('422 for bad roles and for people who are not active members of this organization', async () => {
    const p = await mk();
    const o = ownerA();
    await expectErr(
      await o.post(`projects/${p.id}/members`, {
        membershipId: h.fx.orgA.memberships.employee.id,
        role: 'god',
      }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await o.post(`projects/${p.id}/members`, { role: 'viewer' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await o.post(`projects/${p.id}/members`, {
        membershipId: h.fx.orgB.memberships.employee.id,
        role: 'viewer',
      }),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await o.post(`projects/${p.id}/members`, { membershipId: uuid0, role: 'viewer' }),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await o.patch(`projects/${p.id}/members/${h.fx.orgA.memberships.employee.id}`, {
        role: 'god',
      }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('403 without project.manage_members; project managers may manage members', async () => {
    const p = await mk(team('team_lead'));
    const body3 = { membershipId: h.fx.orgA.memberships.employee.id, role: 'viewer' };
    await expectForbidden(await as('employee').post(`projects/${p.id}/members`, body3)); // guard
    await expectForbidden(await as('team_lead').post(`projects/${p.id}/members`, body3));
    expect((await as('project_manager').post(`projects/${p.id}/members`, body3)).status).toBe(201);
    await expectForbidden(
      await as('employee').delete(`projects/${p.id}/members/${h.fx.orgA.memberships.employee.id}`),
    );
  });

  it('the owner, a manager of the project and an organization owner change a role; others may not', async () => {
    const f = h.fx.orgA;
    const p = await mk({
      members: [
        { membershipId: f.memberships.employee.id, role: 'contributor' },
        { membershipId: f.memberships.team_lead.id, role: 'contributor' },
      ],
    });
    const lead = `projects/${p.id}/members/${f.memberships.team_lead.id}`;
    const roleOf = async () =>
      (
        await ownerA().get<{ membershipId: string; role: string }[]>(`projects/${p.id}/members`)
      ).body.find((m) => m.membershipId === f.memberships.team_lead.id)?.role;

    await expectForbidden(await as('employee').patch(lead, { role: 'viewer' }));
    expect(await roleOf()).toBe('contributor');
    expect((await as('project_manager').patch(lead, { role: 'reviewer' })).status).toBe(200);
    expect((await ownerA().patch(lead, { role: 'approver' })).status).toBe(200);

    // An employee who manages this project leads it, whatever their role in the organization is.
    const emp = `projects/${p.id}/members/${f.memberships.employee.id}`;
    expect((await ownerA().patch(emp, { role: 'manager' })).status).toBe(200);
    expect((await as('employee').patch(lead, { role: 'viewer' })).status).toBe(200);
    expect(await roleOf()).toBe('viewer');
    // And stops leading it once the role is taken back.
    expect((await ownerA().patch(emp, { role: 'contributor' })).status).toBe(200);
    await expectForbidden(await as('employee').patch(lead, { role: 'manager' }));
    expect(await roleOf()).toBe('viewer');
  });

  it('a hidden project does not reveal its roster (404)', async () => {
    const p = await mk({ visibility: 'members' });
    await expectNotFound(await as('employee').get(`projects/${p.id}/members`));
    await expectNotFound(await ownerA().get(`projects/${uuid0}/members`));
  });
});

describe('phases, milestones and deliverables', () => {
  it('phases: create, rename, reorder (dense positions), delete (milestones keep existing)', async () => {
    const p = await mk();
    const o = ownerA();
    const ph = async (name: string) =>
      (
        await o.post<{ id: string; position: number }>(`projects/${p.id}/phases`, {
          name,
          nameAr: `${name}-ar`,
        })
      ).body;
    const a = await ph('A');
    const b = await ph('B');
    const c = await ph('C');
    expect([a.position, b.position, c.position]).toEqual([0, 1, 2]);
    const moved = await o.patch<{ id: string; name: string; position: number }[]>(
      `projects/${p.id}/phases/${c.id}`,
      { position: 0, name: 'C2' },
    );
    expect(moved.status).toBe(200);
    expect(moved.body.map((x) => [x.name, x.position])).toEqual([
      ['C2', 0],
      ['A', 1],
      ['B', 2],
    ]);
    const m = await o.post<{ id: string; phaseId: string | null }>(`projects/${p.id}/milestones`, {
      name: 'M',
      dueDate: '2027-01-01',
      phaseId: a.id,
    });
    expect(m.body.phaseId).toBe(a.id);
    expect((await o.delete(`projects/${p.id}/phases/${a.id}`)).status).toBe(204);
    const d = (await o.get<Project>(`projects/${p.id}`)).body;
    expect(d.phases.map((x) => [x.name, x.position])).toEqual([
      ['C2', 0],
      ['B', 1],
    ]);
    expect(d.milestones[0]?.phaseId).toBeNull();
    // position past the end clamps to the end
    const end = await o.patch<{ name: string; position: number }[]>(
      `projects/${p.id}/phases/${c.id}`,
      { position: 99 },
    );
    expect(end.body.map((x) => x.name)).toEqual(['B', 'C2']);
  });

  it('phases: 404 for another project, 422 for bad input', async () => {
    const p1 = await mk();
    const p2 = await mk();
    const o = ownerA();
    const ph = (await o.post<{ id: string }>(`projects/${p1.id}/phases`, { name: 'A' })).body;
    await expectNotFound(await o.patch(`projects/${p2.id}/phases/${ph.id}`, { name: 'x' }));
    await expectNotFound(await o.delete(`projects/${p2.id}/phases/${ph.id}`));
    await expectErr(
      await o.post(`projects/${p1.id}/phases`, { name: '' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await o.patch(`projects/${p1.id}/phases/${ph.id}`, {}),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await o.patch(`projects/${p1.id}/phases/${ph.id}`, { position: -1 }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('milestones: create, update (status sets achievedAt), delete detaches deliverables', async () => {
    const p = await mk();
    const o = ownerA();
    const m = (
      await o.post<{ id: string; status: string }>(`projects/${p.id}/milestones`, {
        name: 'M1',
        dueDate: '2027-02-01',
      })
    ).body;
    expect(m.status).toBe('open');
    const ach = (
      await o.patch<{ status: string; achievedAt: string | null }>(
        `projects/${p.id}/milestones/${m.id}`,
        { status: 'achieved', dueDate: '2027-02-02', name: 'M1b' },
      )
    ).body;
    expect(ach.status).toBe('achieved');
    expect(ach.achievedAt).toBeTruthy();
    const reopened = (
      await o.patch<{ achievedAt: string | null }>(`projects/${p.id}/milestones/${m.id}`, {
        status: 'open',
      })
    ).body;
    expect(reopened.achievedAt).toBeNull();
    const d = (
      await o.post<{ id: string; milestoneId: string | null }>(`projects/${p.id}/deliverables`, {
        name: 'D',
        milestoneId: m.id,
      })
    ).body;
    expect(d.milestoneId).toBe(m.id);
    expect((await o.delete(`projects/${p.id}/milestones/${m.id}`)).status).toBe(204);
    const detail = (await o.get<Project>(`projects/${p.id}`)).body;
    expect(detail.milestones).toEqual([]);
    expect(detail.deliverables[0]?.milestoneId).toBeNull();
  });

  it('milestones: 422 for a phase of another project, 404 for unknown ids, 422 for bad input', async () => {
    const p1 = await mk();
    const p2 = await mk();
    const o = ownerA();
    const foreignPhase = (await o.post<{ id: string }>(`projects/${p2.id}/phases`, { name: 'F' }))
      .body;
    const e = await expectErr(
      await o.post(`projects/${p1.id}/milestones`, {
        name: 'x',
        dueDate: '2027-01-01',
        phaseId: foreignPhase.id,
      }),
      422,
      'REFERENCE_INVALID',
    );
    expect(e.details?.field).toBe('phaseId');
    const m = (
      await o.post<{ id: string }>(`projects/${p1.id}/milestones`, {
        name: 'x',
        dueDate: '2027-01-01',
      })
    ).body;
    await expectErr(
      await o.patch(`projects/${p1.id}/milestones/${m.id}`, { phaseId: foreignPhase.id }),
      422,
      'REFERENCE_INVALID',
    );
    await expectNotFound(await o.patch(`projects/${p1.id}/milestones/${uuid0}`, { name: 'x' }));
    await expectNotFound(await o.delete(`projects/${p1.id}/milestones/${uuid0}`));
    await expectErr(
      await o.post(`projects/${p1.id}/milestones`, { name: 'x' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await o.post(`projects/${p1.id}/milestones`, { name: 'x', dueDate: 'soon' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await o.patch(`projects/${p1.id}/milestones/${m.id}`, { status: 'late' }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('deliverables: create, update (done sets completedAt), delete; foreign milestone is 422', async () => {
    const p1 = await mk();
    const p2 = await mk();
    const o = ownerA();
    const d = (
      await o.post<{ id: string; required: boolean; status: string }>(
        `projects/${p1.id}/deliverables`,
        { name: 'Doc' },
      )
    ).body;
    expect(d).toMatchObject({ required: true, status: 'pending' });
    const done = (
      await o.patch<{ status: string; completedAt: string | null }>(
        `projects/${p1.id}/deliverables/${d.id}`,
        { status: 'done', required: false, dueDate: '2027-01-05' },
      )
    ).body;
    expect(done.status).toBe('done');
    expect(done.completedAt).toBeTruthy();
    const back = (
      await o.patch<{ completedAt: string | null }>(`projects/${p1.id}/deliverables/${d.id}`, {
        status: 'pending',
        dueDate: null,
      })
    ).body;
    expect(back.completedAt).toBeNull();
    const foreignMs = (
      await o.post<{ id: string }>(`projects/${p2.id}/milestones`, {
        name: 'x',
        dueDate: '2027-01-01',
      })
    ).body;
    await expectErr(
      await o.post(`projects/${p1.id}/deliverables`, { name: 'x', milestoneId: foreignMs.id }),
      422,
      'REFERENCE_INVALID',
    );
    await expectErr(
      await o.patch(`projects/${p1.id}/deliverables/${d.id}`, { milestoneId: foreignMs.id }),
      422,
      'REFERENCE_INVALID',
    );
    await expectNotFound(await o.patch(`projects/${p2.id}/deliverables/${d.id}`, { name: 'x' }));
    await expectNotFound(await o.delete(`projects/${p1.id}/deliverables/${uuid0}`));
    await expectErr(
      await o.patch(`projects/${p1.id}/deliverables/${d.id}`, {}),
      422,
      'VALIDATION_FAILED',
    );
    expect((await o.delete(`projects/${p1.id}/deliverables/${d.id}`)).status).toBe(204);
    expect((await o.get<Project>(`projects/${p1.id}`)).body.deliverables).toEqual([]);
  });

  it('403 without project.update (reads are fine); 404 when the project is invisible', async () => {
    const p = await mk({ visibility: 'org', phases: [{ name: 'P' }] });
    const ph = (await ownerA().get<Project>(`projects/${p.id}`)).body.phases[0]!.id;
    for (const role of ['employee', 'team_lead']) {
      const api = as(role);
      await expectForbidden(await api.post(`projects/${p.id}/phases`, { name: 'x' }));
      await expectForbidden(await api.patch(`projects/${p.id}/phases/${ph}`, { name: 'x' }));
      await expectForbidden(await api.delete(`projects/${p.id}/phases/${ph}`));
      await expectForbidden(
        await api.post(`projects/${p.id}/milestones`, { name: 'x', dueDate: '2027-01-01' }),
      );
      await expectForbidden(await api.post(`projects/${p.id}/deliverables`, { name: 'x' }));
    }
    expect(
      (await as('project_manager').post(`projects/${p.id}/phases`, { name: 'ok' })).status,
    ).toBe(201);
  });
});

describe('project templates', () => {
  it("lists built-in templates and the organization's own", async () => {
    const name = `Tpl ${code()}`;
    const created = await ownerA().post<{ id: string; builtin: boolean }>('project-templates', {
      name,
      nameAr: 'قالب',
      description: 'd',
      definition: {
        phases: [{ name: 'P' }],
        milestones: [{ name: 'M', offsetDays: 3, phaseIndex: 0 }],
        deliverables: [{ name: 'D' }],
      },
    });
    expect(created.status, created.text).toBe(201);
    expect(created.body.builtin).toBe(false);
    const list = (
      await ownerA().get<{
        items: { id: string | null; key: string | null; builtin: boolean; name: string }[];
      }>('project-templates')
    ).body.items;
    expect(list.filter((t) => t.builtin).map((t) => t.key)).toEqual([
      'website',
      'campaign',
      'mobile',
    ]);
    expect(list.some((t) => t.id === created.body.id && t.name === name)).toBe(true);
    // every role that may create projects may read the list; others may not
    expect((await as('department_manager').get('project-templates')).status).toBe(200);
    await expectForbidden(await as('employee').get('project-templates'));
  });

  it('409 for a duplicate name, 422 for a bad definition, 403 for non-creators', async () => {
    const name = `Dup ${code()}`;
    expect((await ownerA().post('project-templates', { name, definition: {} })).status).toBe(201);
    await expectErr(
      await ownerA().post('project-templates', { name, definition: {} }),
      409,
      'TEMPLATE_NAME_TAKEN',
    );
    await expectErr(
      await ownerA().post('project-templates', { name: 'x' }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await ownerA().post('project-templates', {
        name: 'x',
        definition: { milestones: [{ name: 'm', offsetDays: -2 }] },
      }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await ownerA().post('project-templates', {
        name: 'x',
        definition: { milestones: [{ name: 'm', offsetDays: 1, phaseIndex: 3 }] },
      }),
      422,
      'VALIDATION_FAILED',
    );
    await expectForbidden(
      await as('employee').post('project-templates', { name: 'y', definition: {} }),
    );
    await expectForbidden(
      await as('project_manager').post('project-templates', { name: 'y', definition: {} }),
    );
  });

  it('deleting needs organization-level authority; a department-scoped creator is refused', async () => {
    const t = await h.freshOrg();
    const d = await h.factories.department(t.org.id);
    const dm = await t.addMember('department_manager', { scope: { type: 'department', id: d.id } });
    const owner = h.api.as(t.owner.user, t.org.id);
    const tpl = (
      await owner.post<{ id: string }>('project-templates', { name: 'T', definition: {} })
    ).body;
    const dmApi = h.api.as(dm.user, t.org.id);
    expect((await dmApi.get('project-templates')).status).toBe(200);
    await expectForbidden(await dmApi.post('project-templates', { name: 'U', definition: {} }));
    await expectForbidden(await dmApi.delete(`project-templates/${tpl.id}`));
    expect((await owner.delete(`project-templates/${tpl.id}`)).status).toBe(204);
    await expectNotFound(await owner.delete(`project-templates/${tpl.id}`));
    expect((await audit(t.org.id, 'project_template.delete')).length).toBe(1);
  });
});

describe('cross-tenant isolation', () => {
  it("another organization can neither see nor change an organization's projects, items or templates", async () => {
    const p = await mk({
      phases: [{ name: 'P' }],
      milestones: [{ name: 'M', dueDate: '2027-01-01' }],
      deliverables: [{ name: 'D' }],
    });
    const d = (await ownerA().get<Project>(`projects/${p.id}`)).body;
    const tpl = (
      await ownerA().post<{ id: string }>('project-templates', {
        name: `X ${code()}`,
        definition: {},
      })
    ).body;
    const resources: MatrixResource[] = [
      { name: 'project', orgId: A(), path: `projects/${p.id}` },
      { name: 'project members', orgId: A(), path: `projects/${p.id}/members` },
      {
        name: 'project patch',
        orgId: A(),
        path: `projects/${p.id}`,
        method: 'PATCH',
        body: { title: 'hijack', expectedVersion: 1 },
      },
      {
        name: 'project transition',
        orgId: A(),
        path: `projects/${p.id}/transitions`,
        method: 'POST',
        body: { to: 'archived', expectedVersion: 1 },
      },
      {
        name: 'add member',
        orgId: A(),
        path: `projects/${p.id}/members`,
        method: 'POST',
        body: { membershipId: h.fx.orgB.memberships.employee.id, role: 'viewer' },
      },
      {
        name: 'phase',
        orgId: A(),
        path: `projects/${p.id}/phases/${d.phases[0]!.id}`,
        method: 'PATCH',
        body: { name: 'hijack' },
      },
      {
        name: 'milestone',
        orgId: A(),
        path: `projects/${p.id}/milestones/${d.milestones[0]!.id}`,
        method: 'DELETE',
      },
      {
        name: 'deliverable',
        orgId: A(),
        path: `projects/${p.id}/deliverables/${d.deliverables[0]!.id}`,
        method: 'PATCH',
        body: { status: 'done' },
      },
      { name: 'template', orgId: A(), path: `project-templates/${tpl.id}`, method: 'DELETE' },
    ];
    const ownerBActor = { name: 'org B owner', user: h.fx.orgB.users.owner, orgId: h.fx.orgB.id };
    const pmBActor = {
      name: 'org B project manager',
      user: h.fx.orgB.users.project_manager,
      orgId: h.fx.orgB.id,
    };
    for (const c of crossTenantMatrix(resources, [ownerBActor])) await c.check(h.api);
    // a project manager (no project.create) is refused on templates before the lookup, and sees nothing else either
    for (const c of crossTenantMatrix(
      resources.filter((r) => r.name !== 'template'),
      [pmBActor],
    )) {
      await c.check(h.api);
    }
    // nothing changed
    const after = (await ownerA().get<Project>(`projects/${p.id}`)).body;
    expect(after).toMatchObject({ title: p.title, status: 'draft', version: 1 });
    expect(after.phases[0]?.name).toBe('P');
    expect(after.deliverables[0]?.status).toBe('pending');
  });

  it("lists never include another organization's projects, even with its filters", async () => {
    const pb = await mk({}, ownerB(), h.fx.orgB);
    const list = (
      await ownerA().get<Page<Project>>('projects', { query: { limit: 100, status: 'all' } })
    ).body.items.map((i) => i.id);
    expect(list).not.toContain(pb.id);
    const byOwner = await ownerA().get<Page<Project>>('projects', {
      query: { ownerMembershipId: h.fx.orgB.memberships.project_manager.id },
    });
    expect(byOwner.body.items).toEqual([]);
    const byDept = await ownerA().get<Page<Project>>('projects', {
      query: { departmentId: h.fx.orgB.department.id },
    });
    expect(byDept.body.items).toEqual([]);
    const templates = (
      await ownerA().get<{ items: { id: string | null }[] }>('project-templates')
    ).body.items.map((t) => t.id);
    const tb = (
      await ownerB().post<{ id: string }>('project-templates', {
        name: `B only ${code()}`,
        definition: {},
      })
    ).body;
    expect(templates).not.toContain(tb.id);
  });

  it('a membership id of another organization is never accepted as a member, owner or grant scope', async () => {
    const p = await mk();
    await expectErr(
      await ownerA().post(`projects/${p.id}/members`, {
        membershipId: h.fx.orgB.memberships.owner.id,
        role: 'manager',
      }),
      422,
      'REFERENCE_INVALID',
    );
    const t = await h.freshOrg();
    await expect(
      h.factories.grantRole(t.org.id, t.owner.membership.id, 'employee', {
        type: 'project',
        id: p.id,
      }),
    ).rejects.toThrow();
  });

  it('the same project code can exist in both organizations independently', async () => {
    const c = code();
    const a = await mk({ code: c });
    const b = await mk({ code: c }, ownerB(), h.fx.orgB);
    expect(a.id).not.toBe(b.id);
    expect(
      (await ownerA().get<Page<Project>>('projects', { query: { q: c } })).body.items.map(
        (i) => i.id,
      ),
    ).toEqual([a.id]);
  });
});
