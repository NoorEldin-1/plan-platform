import { describe, expect, it } from 'vitest';
import { DEFAULT_ROLES } from './roles.js';
import {
  canLeadProject,
  canReadProject,
  placementResource,
  projectResource,
  type ProjectAccessRow,
} from './project-access.js';
import { can } from './evaluate.js';
import { withProjectLead, withProjectReviewer } from './project-lead.js';
import type { Principal } from './types.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const WS = '22222222-2222-4222-8222-222222222222';
const D1 = '33333333-3333-4333-8333-333333333333';
const D2 = '44444444-4444-4444-8444-444444444444';
const PID = '55555555-5555-4555-8555-555555555555';
const ME = '66666666-6666-4666-8666-666666666666';
const OTHER = '77777777-7777-4777-8777-777777777777';

const project = (over: Partial<ProjectAccessRow> = {}): ProjectAccessRow => ({
  id: PID,
  organizationId: ORG,
  deletedAt: null,
  workspaceId: WS,
  departmentId: D1,
  ownerMembershipId: OTHER,
  visibility: 'members',
  ...over,
});

const principal = (grants: Principal['grants'], over: Partial<Principal> = {}): Principal => ({
  userId: 'u',
  organizationId: ORG,
  membershipId: ME,
  status: 'active',
  membershipType: 'internal',
  grants,
  ...over,
});
const orgGrant = (role: keyof typeof DEFAULT_ROLES) => ({
  role: DEFAULT_ROLES[role],
  scopeType: 'org' as const,
  scopeId: ORG,
});

describe('withProjectLead', () => {
  const base = {
    userId: 'u1',
    organizationId: ORG,
    membershipId: ME,
    status: 'active' as const,
    membershipType: 'internal' as const,
    grants: [],
  };
  it('opens the led project (budget too) and nothing else', () => {
    const lead = withProjectLead(base, [PID]);
    const other = project({ id: OTHER });
    expect(canReadProject(lead, project(), true)).toBe(true);
    expect(can(lead, 'project.manage_budget', projectResource(project()))).toBe(true);
    expect(can(lead, 'project.archive', projectResource(project()))).toBe(true);
    expect(can(lead, 'role.grant', projectResource(project()))).toBe(false);
    expect(can(lead, 'project.read', projectResource(other))).toBe(false);
  });
  it('never applies to a client, and a deleted project stays hidden', () => {
    const client = { ...base, membershipType: 'client' as const };
    expect(withProjectLead(client, [PID]).grants).toEqual([]);
    expect(
      canReadProject(withProjectLead(base, [PID]), project({ deletedAt: new Date() }), true),
    ).toBe(false);
  });
  it('a project reviewer reviews in that project only, and does not run it', () => {
    const reviewer = withProjectReviewer(base, [PID]);
    expect(can(reviewer, 'task.review', projectResource(project()))).toBe(true);
    expect(can(reviewer, 'task.review', projectResource(project({ id: OTHER })))).toBe(false);
    expect(can(reviewer, 'task.assign', projectResource(project()))).toBe(false);
    expect(can(reviewer, 'project.manage_members', projectResource(project()))).toBe(false);
    const client = { ...base, membershipType: 'client' as const };
    expect(withProjectReviewer(client, [PID]).grants).toEqual([]);
  });
});

describe('projectResource', () => {
  it('lists workspace, department and the project itself, skipping what is unset', () => {
    expect(projectResource(project()).scopes).toEqual([
      { type: 'workspace', id: WS },
      { type: 'department', id: D1 },
      { type: 'project', id: PID },
    ]);
    expect(projectResource(project({ workspaceId: null, departmentId: null })).scopes).toEqual([
      { type: 'project', id: PID },
    ]);
  });

  it('describes where a new project would live', () => {
    expect(placementResource(ORG, null, D1).scopes).toEqual([{ type: 'department', id: D1 }]);
    expect(placementResource(ORG, undefined, undefined).scopes).toEqual([]);
  });
});

describe('canReadProject', () => {
  const employee = principal([orgGrant('employee')]);
  const executive = principal([orgGrant('executive')]);
  const dm1 = principal([
    { role: DEFAULT_ROLES.department_manager, scopeType: 'department', scopeId: D1 },
  ]);

  it('only people in the project and organization owners; visibility opens nothing', () => {
    for (const visibility of ['members', 'org'] as const) {
      const p = project({ visibility });
      expect(canReadProject(employee, p, false)).toBe(false);
      expect(canReadProject(employee, p, true)).toBe(true);
      expect(canReadProject(employee, { ...p, ownerMembershipId: ME }, false)).toBe(true);
      expect(canReadProject(executive, p, false)).toBe(false);
      expect(canReadProject(dm1, p, false)).toBe(false);
      expect(canReadProject(dm1, p, true)).toBe(true);
      expect(canReadProject(principal([orgGrant('owner')]), p, false)).toBe(true);
    }
  });

  it('canLeadProject: a wide role is not enough, the project owner/manager and organization owner are', () => {
    const p = project();
    expect(canLeadProject(dm1, 'project.update', p)).toBe(false);
    expect(canLeadProject(principal([orgGrant('project_manager')]), 'project.update', p)).toBe(
      false,
    );
    for (const lead of [withProjectLead(employee, [PID]), principal([orgGrant('owner')])]) {
      expect(canLeadProject(lead, 'project.update', p)).toBe(true);
      expect(canLeadProject(lead, 'project.archive', p)).toBe(true);
    }
    expect(
      canLeadProject(withProjectLead(employee, [PID]), 'project.update', project({ id: OTHER })),
    ).toBe(false);
  });

  it('portal visibility behaves like members for staff', () => {
    expect(canReadProject(employee, project({ visibility: 'portal' }), false)).toBe(false);
    expect(canReadProject(employee, project({ visibility: 'portal' }), true)).toBe(true);
  });

  it('needs project.read on the project: a grant in another department does not count', () => {
    expect(canReadProject(dm1, project({ departmentId: D2 }), true)).toBe(false);
    expect(canReadProject(dm1, project({ departmentId: D2, visibility: 'org' }), false)).toBe(
      false,
    );
  });

  it('a project-scoped grant covers exactly that project', () => {
    const pm = principal([
      { role: DEFAULT_ROLES.project_manager, scopeType: 'project', scopeId: PID },
    ]);
    expect(canReadProject(pm, project(), false)).toBe(true);
    expect(canReadProject(pm, project({ id: OTHER }), true)).toBe(false);
  });

  it('refuses suspended, client and role-less principals', () => {
    expect(
      canReadProject({ ...employee, status: 'suspended' }, project({ visibility: 'org' }), true),
    ).toBe(false);
    expect(
      canReadProject(
        { ...employee, membershipType: 'client' },
        project({ visibility: 'org' }),
        true,
      ),
    ).toBe(false);
    expect(canReadProject(principal([]), project({ visibility: 'org' }), true)).toBe(false);
  });
});
