import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { DEFAULT_ROLES, type Principal } from '@plan/permissions';
import { describe, expect, it } from 'vitest';
import {
  canReadProject,
  capabilitiesFor,
  placementResource,
  projectResource,
  type ProjectAccessRow,
} from './projects.access.js';
import { toMilestoneDto, toPhaseDto } from './projects.dto.js';
import {
  PROJECT_ERROR,
  alreadyMember,
  codeTaken,
  gatesNotMet,
  illegalTransition,
  isArchivedViolation,
  isUniqueViolation,
  ownerLocked,
  projectArchived,
} from './projects.errors.js';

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

  it('org visibility: anyone who holds project.read', () => {
    expect(canReadProject(employee, project({ visibility: 'org' }), false)).toBe(true);
  });

  it('members visibility: only owner, members and oversight roles', () => {
    const p = project();
    expect(canReadProject(employee, p, false)).toBe(false);
    expect(canReadProject(employee, p, true)).toBe(true);
    expect(canReadProject(employee, project({ ownerMembershipId: ME }), false)).toBe(true);
    expect(canReadProject(executive, p, false)).toBe(true); // report.read
    expect(canReadProject(dm1, p, false)).toBe(true); // project.manage_members in its department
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

describe('capabilitiesFor', () => {
  it('derives the actions the caller may take on the project', () => {
    expect(capabilitiesFor(principal([orgGrant('owner')]), project())).toEqual({
      update: true,
      archive: true,
      deliver: true,
      manageMembers: true,
    });
    expect(capabilitiesFor(principal([orgGrant('project_manager')]), project())).toEqual({
      update: true,
      archive: false,
      deliver: true,
      manageMembers: true,
    });
    expect(capabilitiesFor(principal([orgGrant('employee')]), project())).toEqual({
      update: false,
      archive: false,
      deliver: false,
      manageMembers: false,
    });
  });
});

describe('dto helpers', () => {
  it('flags only OPEN milestones past their due day as overdue', () => {
    const base = { id: 'm', name: 'M', nameAr: null, phaseId: null, achievedAt: null };
    const due = new Date('2026-12-01T00:00:00Z');
    expect(toMilestoneDto({ ...base, dueDate: due, status: 'open' }, '2026-12-02').overdue).toBe(
      true,
    );
    expect(toMilestoneDto({ ...base, dueDate: due, status: 'open' }, '2026-12-01').overdue).toBe(
      false,
    );
    expect(
      toMilestoneDto({ ...base, dueDate: due, status: 'achieved' }, '2026-12-09').overdue,
    ).toBe(false);
  });

  it('renders dates as plain YYYY-MM-DD days', () => {
    const m = toMilestoneDto({
      id: 'm',
      name: 'M',
      nameAr: null,
      phaseId: null,
      achievedAt: null,
      status: 'open',
      dueDate: new Date('2027-01-31T00:00:00Z'),
    });
    expect(m.dueDate).toBe('2027-01-31');
    expect(toPhaseDto({ id: 'p', name: 'P', nameAr: 'ب', position: 2 })).toEqual({
      id: 'p',
      name: 'P',
      nameAr: 'ب',
      position: 2,
    });
  });
});

describe('error factories', () => {
  const body = (e: HttpException) => e.getResponse() as { code: string; details?: unknown };

  it('map to the documented status and code', () => {
    expect([codeTaken('ABC').getStatus(), body(codeTaken('ABC')).code]).toEqual([
      409,
      PROJECT_ERROR.CODE_TAKEN,
    ]);
    expect([projectArchived().getStatus(), body(projectArchived()).code]).toEqual([
      409,
      PROJECT_ERROR.ARCHIVED,
    ]);
    expect([alreadyMember().getStatus(), body(alreadyMember()).code]).toEqual([
      409,
      PROJECT_ERROR.ALREADY_MEMBER,
    ]);
    expect([ownerLocked().getStatus(), body(ownerLocked()).code]).toEqual([
      409,
      PROJECT_ERROR.OWNER_LOCKED,
    ]);
    const t = illegalTransition('draft', 'delivered', ['active']);
    expect([t.getStatus(), body(t).code, body(t).details]).toEqual([
      409,
      PROJECT_ERROR.ILLEGAL_TRANSITION,
      { from: 'draft', to: 'delivered', allowed: ['active'] },
    ]);
    const g = gatesNotMet([{ code: 'X', count: 1 }]);
    expect([g.getStatus(), body(g).code]).toEqual([422, PROJECT_ERROR.GATES_NOT_MET]);
  });

  it('recognizes the archive trigger and unique violations', () => {
    expect(isArchivedViolation(new Error('project abc is archived and read-only'))).toBe(true);
    expect(
      isArchivedViolation({ message: 'x', meta: { message: 'project is archived and read-only' } }),
    ).toBe(true);
    expect(isArchivedViolation(new Error('boom'))).toBe(false);
    expect(isArchivedViolation(null)).toBe(false);
    expect(isUniqueViolation({ code: 'P2002' })).toBe(true);
    expect(isUniqueViolation(new Error('Unique constraint failed'))).toBe(true);
    expect(isUniqueViolation(new Error('other'))).toBe(false);
  });
});
