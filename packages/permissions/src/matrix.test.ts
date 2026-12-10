import { describe, expect, it } from 'vitest';
import { PERMISSIONS, PERMISSION_DEFINITIONS, type Permission } from './catalog.js';
import { can } from './evaluate.js';
import { DEFAULT_ROLES, DEFAULT_ROLE_KEYS, type DefaultRoleKey } from './roles.js';
import { CLIENT_SCOPE_TYPES, SCOPE_TYPES, scopeRank, type ScopeType } from './scope.js';
import {
  CHAIN,
  OTHER_ORG,
  SCOPE_IDS,
  USER,
  grantAt,
  principalWith,
  resourceAt,
} from './testing.fixtures.js';
import type { ResourceContext } from './types.js';

/**
 * Table-driven role x permission x grant-scope x resource-position matrix.
 * The oracle below is intentionally simple and independent of the engine.
 */

type Position = 'inside' | 'sibling' | 'broader-only';

function chainFor(position: Position, scope: ScopeType): ResourceContext {
  if (position === 'inside') return resourceAt(CHAIN);
  if (position === 'sibling') {
    return resourceAt(CHAIN.map((s) => (s.type === scope ? { ...s, id: `${s.id}-other` } : s)));
  }
  // Resource that exists only above the grant's scope (e.g. creating a project in a department).
  return resourceAt(CHAIN.filter((s) => scopeRank(s.type) < scopeRank(scope)));
}

function covered(position: Position, scope: ScopeType): boolean {
  if (scope === 'org') return position !== 'sibling';
  return position === 'inside';
}

interface Facts {
  roleKey: DefaultRoleKey;
  permission: Permission;
  scope: ScopeType;
  position: Position;
  participant: boolean;
  membershipType: 'internal' | 'client';
}

function expected(f: Facts): boolean {
  const role = DEFAULT_ROLES[f.roleKey];
  const def = PERMISSION_DEFINITIONS[f.permission];
  if (!covered(f.position, f.scope)) return false;
  const unconditional = role.permissions.includes(f.permission);
  const conditional = role.participantOnly.includes(f.permission) && f.participant;
  if (!unconditional && !conditional) return false;
  if (scopeRank(f.scope) > scopeRank(def.narrowestScope)) return false;
  const clientLimited = f.membershipType === 'client' || role.isClientRole === true;
  if (clientLimited) {
    if (def.audience === 'internal') return false;
    if (!CLIENT_SCOPE_TYPES.includes(f.scope)) return false;
  }
  return true;
}

const positions: Position[] = ['inside', 'sibling', 'broader-only'];
const memberships = ['internal', 'client'] as const;

describe('authorization matrix (role x permission x scope x position)', () => {
  const cases = DEFAULT_ROLE_KEYS.flatMap((roleKey) =>
    SCOPE_TYPES.flatMap((scope) =>
      memberships.flatMap((membershipType) =>
        // An org-scope grant has no sibling node: other orgs are covered by the isolation tests.
        positions
          .filter((position) => !(scope === 'org' && position === 'sibling'))
          .flatMap((position) =>
            [false, true].map((participant) => ({
              roleKey,
              scope,
              membershipType,
              position,
              participant,
            })),
          ),
      ),
    ),
  );

  it.each(cases)(
    '$roleKey @ $scope grant, $membershipType member, resource $position (participant=$participant)',
    ({ roleKey, scope, membershipType, position, participant }) => {
      const principal = principalWith([grantAt(roleKey, scope)], { membershipType });
      const resource = {
        ...chainFor(position, scope),
        ...(participant ? { participantIds: [USER] } : {}),
      };
      const mismatches = PERMISSIONS.filter(
        (permission) =>
          can(principal, permission, resource) !==
          expected({ roleKey, permission, scope, position, participant, membershipType }),
      );
      expect(mismatches).toEqual([]);
    },
  );

  it('covers a large number of cells', () => {
    expect(cases.length * PERMISSIONS.length).toBeGreaterThan(10000);
  });
});

describe('cross-organization isolation (every role, every permission)', () => {
  it.each(DEFAULT_ROLE_KEYS)('%s never reaches another organization', (roleKey) => {
    for (const scope of SCOPE_TYPES) {
      const principal = principalWith([grantAt(roleKey, scope)]);
      const foreign: ResourceContext = { ...resourceAt(CHAIN), organizationId: OTHER_ORG };
      for (const permission of PERMISSIONS) {
        expect(can(principal, permission, foreign)).toBe(false);
      }
    }
  });

  it.each(DEFAULT_ROLE_KEYS)(
    '%s grant for a foreign org id does not apply at org scope',
    (roleKey) => {
      const principal = principalWith([grantAt(roleKey, 'org', OTHER_ORG)]);
      for (const permission of PERMISSIONS) {
        expect(can(principal, permission, resourceAt([]))).toBe(false);
      }
    },
  );
});

describe('suspension and inactive membership (every role, every permission)', () => {
  const statuses = ['suspended', 'removed', 'invited'] as const;
  it.each(DEFAULT_ROLE_KEYS.flatMap((r) => statuses.map((s) => ({ r, s }))))(
    '$r with status $s is denied everything',
    ({ r, s }) => {
      const principal = principalWith([grantAt(r, 'org')], { status: s });
      for (const permission of PERMISSIONS) {
        expect(can(principal, permission, resourceAt([]))).toBe(false);
        expect(can(principal, permission, resourceAt(CHAIN))).toBe(false);
      }
    },
  );
});

describe('client isolation', () => {
  const internalOnly = PERMISSIONS.filter((p) => PERMISSION_DEFINITIONS[p].audience === 'internal');

  it.each(DEFAULT_ROLE_KEYS)(
    'a client membership holding the %s role gets no internal permission anywhere',
    (roleKey) => {
      for (const scope of SCOPE_TYPES) {
        const principal = principalWith([grantAt(roleKey, scope)], { membershipType: 'client' });
        for (const permission of internalOnly) {
          expect(can(principal, permission, resourceAt(CHAIN))).toBe(false);
          expect(can(principal, permission, resourceAt([]))).toBe(false);
        }
      }
    },
  );

  it('the client role reaches only its client-safe permissions, only at project/resource scope', () => {
    const allowed = (scope: ScopeType) =>
      PERMISSIONS.filter((p) =>
        can(
          principalWith([grantAt('client', scope)], { membershipType: 'client' }),
          p,
          resourceAt(CHAIN),
        ),
      );
    expect(allowed('project').sort()).toEqual([...DEFAULT_ROLES.client.permissions].sort());
    expect(allowed('resource').sort()).toEqual(
      [...DEFAULT_ROLES.client.permissions]
        .filter(
          (p) =>
            scopeRank('resource') <=
            scopeRank(PERMISSION_DEFINITIONS[p as Permission].narrowestScope),
        )
        .sort(),
    );
    for (const broad of ['org', 'workspace', 'department'] as const) {
      expect(allowed(broad)).toEqual([]);
    }
  });

  it('a custom role flagged as client but stuffed with internal permissions stays capped', () => {
    const sneaky = {
      key: 'sneaky',
      isClientRole: true,
      permissions: ['project.read', 'task.update', 'role.manage', 'org.manage'],
    };
    const principal = principalWith([grantAt(sneaky, 'project')]);
    expect(can(principal, 'project.read', resourceAt(CHAIN))).toBe(true);
    for (const permission of ['task.update', 'role.manage', 'org.manage'] as const) {
      expect(can(principal, permission, resourceAt(CHAIN))).toBe(false);
    }
  });

  it('an internal member holding an extra client grant does not widen the client grant', () => {
    const principal = principalWith([grantAt('client', 'org')]);
    expect(can(principal, 'project.read', resourceAt(CHAIN))).toBe(false);
  });
});

describe('explicit default-role expectations (hand-written, not derived)', () => {
  const at = (role: DefaultRoleKey, scope: ScopeType, userId = USER) =>
    principalWith([grantAt(role, scope)], { userId });
  const task = resourceAt(CHAIN);

  it('owner holds every staff permission at org scope', () => {
    const owner = at('owner', 'org');
    for (const p of PERMISSIONS) {
      expect(can(owner, p, task)).toBe(PERMISSION_DEFINITIONS[p].audience !== 'client');
    }
  });

  it('executive reads and exports reports but cannot manage anything', () => {
    const exec = at('executive', 'org');
    expect(can(exec, 'report.read', task)).toBe(true);
    expect(can(exec, 'report.export', task)).toBe(true);
    expect(can(exec, 'approval.decide', task)).toBe(true);
    for (const p of [
      'org.manage',
      'role.manage',
      'project.update',
      'task.assign',
      'audit.read',
      'social.publish',
    ] as const) {
      expect(can(exec, p, task)).toBe(false);
    }
  });

  it('only owners can transfer ownership, manage roles, read audit logs', () => {
    for (const key of DEFAULT_ROLE_KEYS) {
      for (const scope of SCOPE_TYPES) {
        const principal = at(key, scope);
        for (const p of [
          'org.transfer_ownership',
          'role.manage',
          'audit.read',
          'audit.export',
          'admin.settings',
        ] as const) {
          expect(can(principal, p, resourceAt([]))).toBe(key === 'owner' && scope === 'org');
        }
      }
    }
  });

  it('only the publisher and owner publish; marketing manager cannot', () => {
    const holders = DEFAULT_ROLE_KEYS.filter(
      (k) =>
        can(at(k, 'workspace'), 'social.publish', task) ||
        can(at(k, 'org'), 'social.publish', task),
    );
    expect(holders.sort()).toEqual(['owner', 'publisher']);
  });

  it('employee updates and submits only work they participate in', () => {
    const employee = at('employee', 'project');
    expect(can(employee, 'task.update', task)).toBe(false);
    expect(can(employee, 'task.update', { ...task, participantIds: [USER] })).toBe(true);
    expect(can(employee, 'task.submit', { ...task, participantIds: ['someone-else'] })).toBe(false);
    expect(can(employee, 'task.assign', { ...task, participantIds: [USER] })).toBe(false);
    expect(can(employee, 'timesheet.log', task)).toBe(true);
  });

  it('department manager acts only inside their department', () => {
    const dm = at('department_manager', 'department');
    expect(
      can(dm, 'project.create', resourceAt([{ type: 'department', id: SCOPE_IDS.department }])),
    ).toBe(true);
    expect(can(dm, 'project.create', resourceAt([{ type: 'department', id: 'dept-9' }]))).toBe(
      false,
    );
    expect(can(dm, 'org.manage', task)).toBe(false);
  });

  it('project manager cannot create or archive projects', () => {
    const pm = at('project_manager', 'project');
    expect(can(pm, 'project.update', task)).toBe(true);
    expect(can(pm, 'project.create', task)).toBe(false);
    expect(can(pm, 'project.archive', task)).toBe(false);
  });
});
