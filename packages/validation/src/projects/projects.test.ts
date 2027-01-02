import { describe, expect, it } from 'vitest';
import {
  BUILTIN_TEMPLATES,
  PROJECT_STATUSES,
  addProjectMember,
  availableTransitions,
  canTransition,
  createDeliverable,
  createMilestone,
  createPhase,
  createProject,
  createProjectTemplate,
  deliveryBlockers,
  expandTemplate,
  isReadOnlyStatus,
  permissionForTransition,
  projectListQuery,
  transitionProject,
  setProjectHealthOverride,
  resetProjectHealthOverrideQuery,
  updateDeliverable,
  updateProject,
  type ProjectStatus,
} from '../index.js';

const id = '3f2b8c1e-7d44-4b7a-9a52-0d9a6a1f2c11';

describe('project lifecycle', () => {
  const legal: [ProjectStatus, ProjectStatus][] = [
    ['draft', 'active'],
    ['draft', 'archived'],
    ['active', 'on_hold'],
    ['active', 'delivered'],
    ['active', 'archived'],
    ['on_hold', 'active'],
    ['on_hold', 'archived'],
    ['delivered', 'archived'],
    ['archived', 'active'],
  ];

  it('allows exactly the documented transitions and nothing else', () => {
    for (const from of PROJECT_STATUSES) {
      for (const to of PROJECT_STATUSES) {
        const expected = legal.some(([f, t]) => f === from && t === to);
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(expected);
      }
    }
  });

  it('never allows a status to transition to itself', () => {
    for (const s of PROJECT_STATUSES) expect(canTransition(s, s)).toBe(false);
  });

  it('lists the next states for each state', () => {
    expect(availableTransitions('draft')).toEqual(['active', 'archived']);
    expect(availableTransitions('delivered')).toEqual(['archived']);
    expect(availableTransitions('archived')).toEqual(['active']);
  });

  it('only archived projects are read-only', () => {
    expect(PROJECT_STATUSES.filter(isReadOnlyStatus)).toEqual(['archived']);
  });

  it('maps each transition to the permission that guards it', () => {
    expect(permissionForTransition('active', 'archived')).toBe('project.archive');
    expect(permissionForTransition('draft', 'archived')).toBe('project.archive');
    expect(permissionForTransition('archived', 'active')).toBe('project.archive');
    expect(permissionForTransition('active', 'delivered')).toBe('project.deliver');
    expect(permissionForTransition('draft', 'active')).toBe('project.update');
    expect(permissionForTransition('active', 'on_hold')).toBe('project.update');
    expect(permissionForTransition('on_hold', 'active')).toBe('project.update');
  });

  it('delivery is blocked by outstanding required deliverables only', () => {
    expect(deliveryBlockers({ requiredPending: 0, optionalPending: 3 })).toEqual([]);
    expect(
      deliveryBlockers({
        requiredPending: 0,
        optionalPending: 0,
        pendingGates: ['G3'],
        openRequiredStages: ['S11', 'S12'],
      }),
    ).toEqual([
      { code: 'PROCEDURE_GATES_PENDING', count: 1, codes: ['G3'] },
      { code: 'REQUIRED_STAGES_OPEN', count: 2, codes: ['S11', 'S12'] },
    ]);
    expect(deliveryBlockers({ requiredPending: 2, optionalPending: 0 })).toEqual([
      { code: 'REQUIRED_DELIVERABLES_OUTSTANDING', count: 2 },
    ]);
  });
});

describe('createProject', () => {
  const base = {
    title: 'Website',
    code: 'web',
    ownerMembershipId: id,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
  };

  it('normalizes the code to upper case and defaults visibility', () => {
    const r = createProject.parse(base);
    expect(r.code).toBe('WEB');
    expect(r.visibility).toBe('members');
  });

  it('rejects bad codes', () => {
    for (const code of ['a', '1ab', 'ABCDEFG', 'AB-C', '', 'A B']) {
      expect(createProject.safeParse({ ...base, code }).success, code).toBe(false);
    }
  });

  it('rejects a target date before the start date and malformed dates', () => {
    expect(createProject.safeParse({ ...base, targetDate: '2026-12-13' }).success).toBe(false);
    expect(createProject.safeParse({ ...base, startDate: '14/12/2026' }).success).toBe(false);
    expect(createProject.safeParse({ ...base, startDate: '2026-02-30' }).success).toBe(false);
    expect(createProject.safeParse({ ...base, targetDate: base.startDate }).success).toBe(true);
  });

  it('budget and currency come together, as exact decimals', () => {
    expect(createProject.safeParse({ ...base, budget: '10.50' }).success).toBe(false);
    expect(createProject.safeParse({ ...base, currency: 'EGP' }).success).toBe(false);
    expect(createProject.safeParse({ ...base, budget: '10.50', currency: 'EGP' }).success).toBe(
      true,
    );
    expect(createProject.safeParse({ ...base, budget: 10.5, currency: 'EGP' }).success).toBe(false);
    expect(createProject.safeParse({ ...base, budget: '-1', currency: 'EGP' }).success).toBe(false);
    expect(createProject.safeParse({ ...base, budget: '1.234', currency: 'EGP' }).success).toBe(
      false,
    );
    expect(createProject.safeParse({ ...base, budget: '1', currency: 'egp' }).success).toBe(false);
  });

  it('refuses a template key together with a template id, and unknown fields', () => {
    expect(
      createProject.safeParse({ ...base, templateKey: 'website', templateId: id }).success,
    ).toBe(false);
    expect(createProject.safeParse({ ...base, status: 'active' }).success).toBe(false);
    expect(createProject.safeParse({ ...base, organizationId: id }).success).toBe(false);
  });

  it('keeps milestones inside the project dates', () => {
    const ok = createProject.safeParse({
      ...base,
      milestones: [{ name: 'M', dueDate: '2027-01-01' }],
    });
    expect(ok.success).toBe(true);
    const early = createProject.safeParse({
      ...base,
      milestones: [{ name: 'M', dueDate: '2026-12-01' }],
    });
    expect(early.success).toBe(false);
    const late = createProject.safeParse({
      ...base,
      milestones: [{ name: 'M', dueDate: '2027-04-01' }],
    });
    expect(late.success).toBe(false);
  });

  it('requires milestone phase indexes to point at a listed phase', () => {
    const bad = createProject.safeParse({
      ...base,
      phases: [{ name: 'P' }],
      milestones: [{ name: 'M', dueDate: '2027-01-01', phaseIndex: 1 }],
    });
    expect(bad.success).toBe(false);
  });

  it('lists each member at most once', () => {
    const dup = createProject.safeParse({
      ...base,
      members: [
        { membershipId: id, role: 'contributor' },
        { membershipId: id, role: 'reviewer' },
      ],
    });
    expect(dup.success).toBe(false);
  });
});

describe('other project schemas', () => {
  it('updateProject needs a change and a version, and cannot touch code or status', () => {
    expect(updateProject.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(updateProject.safeParse({ title: 'x' }).success).toBe(false);
    expect(updateProject.safeParse({ title: 'x', expectedVersion: 1 }).success).toBe(true);
    expect(updateProject.safeParse({ code: 'NEW', expectedVersion: 1, title: 'x' }).success).toBe(
      false,
    );
    expect(updateProject.safeParse({ status: 'active', expectedVersion: 1 }).success).toBe(false);
    expect(
      updateProject.safeParse({ budget: null, currency: null, expectedVersion: 1 }).success,
    ).toBe(true);
    expect(updateProject.safeParse({ budget: '5.00', expectedVersion: 1 }).success).toBe(true);
  });

  it('transitionProject needs a known target state', () => {
    expect(transitionProject.safeParse({ to: 'active', expectedVersion: 1 }).success).toBe(true);
    expect(transitionProject.safeParse({ to: 'active' }).success).toBe(false);
    expect(transitionProject.safeParse({ to: 'paused', expectedVersion: 1 }).success).toBe(false);
    expect(transitionProject.safeParse({ to: 'active', expectedVersion: 0 }).success).toBe(false);
  });

  it('member, phase, milestone and deliverable bodies', () => {
    expect(addProjectMember.safeParse({ membershipId: id, role: 'viewer' }).success).toBe(true);
    expect(addProjectMember.safeParse({ membershipId: id, role: 'god' }).success).toBe(false);
    expect(createPhase.safeParse({ name: '  ' }).success).toBe(false);
    expect(createPhase.safeParse({ name: 'Design' }).success).toBe(true);
    expect(createMilestone.safeParse({ name: 'M', dueDate: '2027-01-01' }).success).toBe(true);
    expect(createMilestone.safeParse({ name: 'M' }).success).toBe(false);
    expect(createDeliverable.parse({ name: 'D' }).required).toBe(true);
    expect(updateDeliverable.safeParse({}).success).toBe(false);
    expect(updateDeliverable.safeParse({ status: 'done' }).success).toBe(true);
  });

  it('list query defaults and filters', () => {
    expect(projectListQuery.parse({}).limit).toBe(25);
    expect(projectListQuery.safeParse({ status: 'all' }).success).toBe(true);
    expect(projectListQuery.safeParse({ status: 'nope' }).success).toBe(false);
    expect(projectListQuery.safeParse({ ownerMembershipId: 'x' }).success).toBe(false);
  });

  it('template bodies are checked', () => {
    expect(createProjectTemplate.safeParse({ name: 'T', definition: {} }).success).toBe(true);
    expect(
      createProjectTemplate.safeParse({
        name: 'T',
        definition: { phases: [{ name: 'a' }], milestones: [{ name: 'm', offsetDays: 5 }] },
      }).success,
    ).toBe(true);
    expect(
      createProjectTemplate.safeParse({
        name: 'T',
        definition: { milestones: [{ name: 'm', offsetDays: -1 }] },
      }).success,
    ).toBe(false);
    expect(
      createProjectTemplate.safeParse({
        name: 'T',
        definition: { milestones: [{ name: 'm', offsetDays: 1, phaseIndex: 0 }] },
      }).success,
    ).toBe(false);
  });
});

describe('templates', () => {
  it('ships valid built-in templates with unique keys', () => {
    const keys = BUILTIN_TEMPLATES.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('website');
    for (const t of BUILTIN_TEMPLATES) {
      expect(
        createProjectTemplate.safeParse({ name: t.name, definition: t.definition }).success,
        t.key,
      ).toBe(true);
    }
  });

  it('expands offsets from the start date and clamps them to the target date', () => {
    const out = expandTemplate(
      {
        phases: [{ name: 'A' }, { name: 'B' }],
        milestones: [
          { name: 'm1', offsetDays: 10, phaseIndex: 0 },
          { name: 'm2', offsetDays: 400 },
        ],
        deliverables: [{ name: 'd', required: false }],
      },
      '2026-12-14',
      '2027-03-31',
    );
    expect(out.phases.map((p) => p.name)).toEqual(['A', 'B']);
    expect(out.milestones).toEqual([
      { name: 'm1', dueDate: '2026-12-24', phaseIndex: 0 },
      { name: 'm2', dueDate: '2027-03-31' },
    ]);
    expect(out.deliverables).toEqual([{ name: 'd', required: false }]);
  });
});

describe('project health override', () => {
  it('needs a known value, a reason and the version', () => {
    expect(
      setProjectHealthOverride.safeParse({
        value: 'off_track',
        reason: 'Client paused',
        expectedVersion: 2,
      }).success,
    ).toBe(true);
    expect(
      setProjectHealthOverride.safeParse({ value: 'off_track', expectedVersion: 2 }).success,
    ).toBe(false);
    expect(
      setProjectHealthOverride.safeParse({ value: 'off_track', reason: '   ', expectedVersion: 2 })
        .success,
    ).toBe(false);
    expect(
      setProjectHealthOverride.safeParse({ value: 'fine', reason: 'x', expectedVersion: 2 })
        .success,
    ).toBe(false);
    expect(
      setProjectHealthOverride.safeParse({
        value: 'at_risk',
        reason: 'x'.repeat(501),
        expectedVersion: 2,
      }).success,
    ).toBe(false);
    expect(
      setProjectHealthOverride.safeParse({ value: 'at_risk', reason: 'x', expectedVersion: 0 })
        .success,
    ).toBe(false);
  });

  it('reset takes the version from the query string', () => {
    expect(resetProjectHealthOverrideQuery.parse({ expectedVersion: '3' })).toEqual({
      expectedVersion: 3,
    });
    expect(resetProjectHealthOverrideQuery.safeParse({}).success).toBe(false);
  });
});
