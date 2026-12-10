import { describe, expect, it } from 'vitest';
import {
  canDefineRole,
  canGrant,
  explainGrantDelegation,
  explainRoleDefinition,
  type GrantTarget,
} from './delegation.js';
import { DEFAULT_ROLES, DEFAULT_ROLE_KEYS, type DefaultRoleKey } from './roles.js';
import type { RoleDefinition } from './types.js';
import {
  DEPT,
  ORG,
  OTHER_ORG,
  PROJECT,
  TASK,
  USER,
  WS,
  grantAt,
  principalWith,
} from './testing.fixtures.js';

const projectTarget: GrantTarget = {
  organizationId: ORG,
  scopeType: 'project',
  scopeId: PROJECT,
  ancestry: [
    { type: 'workspace', id: WS },
    { type: 'department', id: DEPT },
  ],
};
const deptTarget: GrantTarget = {
  organizationId: ORG,
  scopeType: 'department',
  scopeId: DEPT,
  ancestry: [{ type: 'workspace', id: WS }],
};
const orgTarget: GrantTarget = { organizationId: ORG, scopeType: 'org', scopeId: ORG };

const as = (role: DefaultRoleKey, scope: Parameters<typeof grantAt>[1], id?: string) =>
  principalWith([grantAt(role, scope, id)]);

describe('canGrant: scope limits', () => {
  it('owner can grant any default role within its grantable scopes', () => {
    const owner = as('owner', 'org');
    expect(canGrant(owner, DEFAULT_ROLES.executive, orgTarget)).toBe(true);
    expect(canGrant(owner, DEFAULT_ROLES.project_manager, projectTarget)).toBe(true);
    expect(canGrant(owner, DEFAULT_ROLES.department_manager, deptTarget)).toBe(true);
    expect(canGrant(owner, DEFAULT_ROLES.client, projectTarget)).toBe(true);
  });

  it('a department manager delegates only inside their own department', () => {
    const dm = as('department_manager', 'department');
    expect(canGrant(dm, DEFAULT_ROLES.employee, deptTarget)).toBe(true);
    expect(canGrant(dm, DEFAULT_ROLES.employee, projectTarget)).toBe(true); // project lies in their department
    expect(
      canGrant(dm, DEFAULT_ROLES.employee, {
        ...deptTarget,
        scopeId: 'dept-other',
        ancestry: [{ type: 'workspace', id: WS }],
      }),
    ).toBe(false);
    expect(
      canGrant(dm, DEFAULT_ROLES.employee, {
        ...projectTarget,
        ancestry: [
          { type: 'workspace', id: WS },
          { type: 'department', id: 'dept-other' },
        ],
      }),
    ).toBe(false);
  });

  it('cannot delegate at a broader scope than the granter holds', () => {
    const pm = as('project_manager', 'project');
    expect(canGrant(pm, DEFAULT_ROLES.employee, projectTarget)).toBe(true);
    expect(canGrant(pm, DEFAULT_ROLES.employee, deptTarget)).toBe(false);
    expect(canGrant(pm, DEFAULT_ROLES.employee, orgTarget)).toBe(false);
  });

  it('cannot delegate on a different project', () => {
    const pm = as('project_manager', 'project');
    expect(canGrant(pm, DEFAULT_ROLES.employee, { ...projectTarget, scopeId: 'proj-2' })).toBe(
      false,
    );
  });

  it('cannot delegate into another organization', () => {
    const owner = as('owner', 'org');
    expect(
      canGrant(owner, DEFAULT_ROLES.employee, {
        ...orgTarget,
        organizationId: OTHER_ORG,
        scopeId: OTHER_ORG,
      }),
    ).toBe(false);
    expect(
      canGrant(owner, DEFAULT_ROLES.employee, { ...projectTarget, organizationId: OTHER_ORG }),
    ).toBe(false);
  });

  it('a resource-level target inherits coverage from its project grant', () => {
    const pm = as('project_manager', 'project');
    const target: GrantTarget = {
      organizationId: ORG,
      scopeType: 'resource',
      scopeId: TASK,
      ancestry: [{ type: 'project', id: PROJECT }],
    };
    expect(canGrant(pm, { key: 'task-helper', permissions: ['task.read'] }, target)).toBe(true);
  });
});

describe('canGrant: no privilege escalation', () => {
  it('requires role.grant', () => {
    for (const key of [
      'executive',
      'team_lead',
      'employee',
      'marketing_manager',
      'creator_designer',
      'publisher',
      'client',
    ] as const) {
      const granter = principalWith([grantAt(key, key === 'client' ? 'project' : 'org')]);
      expect(
        canGrant(granter, { key: 'tiny', permissions: ['project.read'] }, projectTarget),
        key,
      ).toBe(false);
    }
  });

  it('cannot grant a permission the granter lacks', () => {
    const pm = as('project_manager', 'project');
    const decision = explainGrantDelegation(pm, DEFAULT_ROLES.publisher, projectTarget);
    expect(decision).toMatchObject({ allowed: false, reason: 'grant_exceeds_granter' });
    expect(decision.missingPermissions).toContain('social.publish');
  });

  it('a department manager cannot hand out owner-level powers', () => {
    const dm = as('department_manager', 'department');
    const decision = explainGrantDelegation(dm, DEFAULT_ROLES.owner, deptTarget);
    expect(decision.allowed).toBe(false);
    expect(
      decision.reason === 'role_scope_not_allowed' || decision.reason === 'grant_exceeds_granter',
    ).toBe(true);
    const custom: RoleDefinition = {
      key: 'boss',
      permissions: ['org.manage', 'role.manage', 'project.read'],
    };
    expect(explainGrantDelegation(dm, custom, deptTarget)).toMatchObject({
      allowed: false,
      reason: 'grant_exceeds_granter',
    });
  });

  it('cannot grant role.grant onward unless held (and the role scope allows it)', () => {
    const tl = as('team_lead', 'project');
    expect(canGrant(tl, { key: 'delegator', permissions: ['role.grant'] }, projectTarget)).toBe(
      false,
    );
  });

  it('cannot launder a participant-only permission into an unconditional one', () => {
    const employee = principalWith([
      grantAt('employee', 'project'),
      grantAt({ key: 'granter', permissions: ['role.grant'] }, 'project'),
    ]);
    const unconditional: RoleDefinition = { key: 'u', permissions: ['task.update'] };
    const conditional: RoleDefinition = {
      key: 'c',
      permissions: [],
      participantOnly: ['task.update'],
    };
    expect(canGrant(employee, unconditional, projectTarget)).toBe(false);
    expect(canGrant(employee, conditional, projectTarget)).toBe(true);
  });

  it('every default role is delegable by owner only where its grantableScopes allow', () => {
    const owner = as('owner', 'org');
    for (const key of DEFAULT_ROLE_KEYS) {
      const role = DEFAULT_ROLES[key];
      const targets: Record<string, GrantTarget> = {
        org: orgTarget,
        workspace: { organizationId: ORG, scopeType: 'workspace', scopeId: WS },
        department: deptTarget,
        project: projectTarget,
        resource: {
          organizationId: ORG,
          scopeType: 'resource',
          scopeId: TASK,
          ancestry: [{ type: 'project', id: PROJECT }],
        },
      };
      for (const [scope, target] of Object.entries(targets)) {
        expect(canGrant(owner, role, target), `${key}@${scope}`).toBe(
          (role.grantableScopes as readonly string[]).includes(scope),
        );
      }
    }
  });

  it('ignores catalog-unknown permissions in a role instead of blocking delegation', () => {
    const pm = as('project_manager', 'project');
    expect(
      canGrant(pm, { key: 'legacy', permissions: ['project.read', 'retired.perm'] }, projectTarget),
    ).toBe(true);
  });

  it('is denied for suspended or foreign granters', () => {
    const suspended = principalWith([grantAt('owner', 'org')], { status: 'suspended' });
    expect(canGrant(suspended, DEFAULT_ROLES.employee, projectTarget)).toBe(false);
    const foreign = principalWith([grantAt('owner', 'org')], { organizationId: OTHER_ORG });
    expect(canGrant(foreign, DEFAULT_ROLES.employee, projectTarget)).toBe(false);
    expect(explainGrantDelegation(suspended, DEFAULT_ROLES.employee, projectTarget).reason).toBe(
      'membership_not_active',
    );
  });

  it('honours grant expiry on the granter', () => {
    const expired = principalWith([
      grantAt('owner', 'org', ORG, { expiresAt: '2020-01-01T00:00:00Z' }),
    ]);
    expect(canGrant(expired, DEFAULT_ROLES.employee, projectTarget)).toBe(false);
  });
});

describe('canGrant: clients', () => {
  it('client memberships only receive client roles', () => {
    const owner = as('owner', 'org');
    expect(canGrant(owner, DEFAULT_ROLES.employee, projectTarget, { granteeType: 'client' })).toBe(
      false,
    );
    expect(
      explainGrantDelegation(owner, DEFAULT_ROLES.employee, projectTarget, {
        granteeType: 'client',
      }).reason,
    ).toBe('client_role_required');
    expect(canGrant(owner, DEFAULT_ROLES.client, projectTarget, { granteeType: 'client' })).toBe(
      true,
    );
  });

  it('client roles are only grantable at project or resource scope', () => {
    const owner = as('owner', 'org');
    const customClient: RoleDefinition = {
      key: 'guest',
      isClientRole: true,
      permissions: ['project.read'],
    };
    expect(canGrant(owner, customClient, deptTarget)).toBe(false);
    expect(canGrant(owner, customClient, orgTarget)).toBe(false);
    expect(canGrant(owner, customClient, projectTarget)).toBe(true);
  });

  it('sharing with clients needs client.manage_access, not role.grant', () => {
    const roleGrantOnly = principalWith([
      grantAt(
        {
          key: 'rg',
          permissions: [
            'role.grant',
            'project.read',
            'file.read',
            'comment.create',
            'approval.read',
            'approval.decide',
            'client.portal_access',
          ],
        },
        'project',
      ),
    ]);
    expect(canGrant(roleGrantOnly, DEFAULT_ROLES.client, projectTarget)).toBe(false);
    const sharer = principalWith([
      grantAt(
        {
          key: 'sh',
          permissions: [
            'client.manage_access',
            'project.read',
            'file.read',
            'comment.create',
            'approval.read',
            'approval.decide',
            'client.portal_access',
          ],
        },
        'project',
      ),
    ]);
    expect(canGrant(sharer, DEFAULT_ROLES.client, projectTarget)).toBe(true);
  });

  it('a client role stuffed with internal permissions only needs the client-safe ones held', () => {
    const pm = as('project_manager', 'project');
    const stuffed: RoleDefinition = {
      key: 'stuffed',
      isClientRole: true,
      permissions: ['project.read', 'org.manage', 'social.publish'],
      participantOnly: ['task.update', 'file.read'],
    };
    // internal extras are inert at evaluation time, so they do not block delegation
    expect(canGrant(pm, stuffed, projectTarget)).toBe(true);
  });

  it('a client cannot delegate anything', () => {
    const client = principalWith([grantAt('client', 'project')], { membershipType: 'client' });
    expect(canGrant(client, DEFAULT_ROLES.client, projectTarget)).toBe(false);
  });
});

describe('canGrant: malformed input', () => {
  const owner = as('owner', 'org');
  it.each([
    ['null target', null],
    ['empty org', { ...orgTarget, organizationId: '' }],
    ['bad scope type', { ...orgTarget, scopeType: 'team' }],
    ['empty scope id', { ...projectTarget, scopeId: '' }],
    ['org id mismatch', { ...orgTarget, scopeId: 'other' }],
    ['ancestry not array', { ...projectTarget, ancestry: 'x' }],
    ['ancestor with bad type', { ...projectTarget, ancestry: [{ type: 'team', id: 'x' }] }],
    ['null ancestor', { ...projectTarget, ancestry: [null] }],
    [
      'ancestor narrower than target',
      { ...deptTarget, ancestry: [{ type: 'project', id: PROJECT }] },
    ],
    ['ancestor same type', { ...projectTarget, ancestry: [{ type: 'project', id: 'p0' }] }],
  ])('target: %s', (_n, target) => {
    expect(explainGrantDelegation(owner, DEFAULT_ROLES.employee, target as never)).toMatchObject({
      allowed: false,
      reason: 'invalid_resource',
    });
  });

  it.each([
    ['null role', null],
    ['no key', { permissions: [] }],
    ['permissions not array', { key: 'x', permissions: 'project.read' }],
    ['participantOnly not array', { key: 'x', permissions: [], participantOnly: 'x' }],
  ])('role: %s', (_n, role) => {
    expect(explainGrantDelegation(owner, role as never, projectTarget)).toMatchObject({
      allowed: false,
      reason: 'role_invalid',
    });
  });

  it('applies role.grantableScopes when present', () => {
    expect(
      explainGrantDelegation(
        owner,
        { key: 'x', permissions: ['project.read'], grantableScopes: ['org'] },
        projectTarget,
      ).reason,
    ).toBe('role_scope_not_allowed');
  });
});

describe('role definitions (role.manage)', () => {
  const owner = as('owner', 'org');

  it('owner can define a role within its own permissions', () => {
    expect(
      canDefineRole(owner, {
        permissions: ['project.read', 'task.update'],
        participantOnly: ['task.submit'],
      }),
    ).toBe(true);
  });

  it('requires role.manage at org scope', () => {
    expect(canDefineRole(as('project_manager', 'project'), { permissions: ['project.read'] })).toBe(
      false,
    );
    expect(canDefineRole(as('executive', 'org'), { permissions: ['project.read'] })).toBe(false);
    expect(explainRoleDefinition(principalWith([]), { permissions: [] }).reason).toBe(
      'no_matching_grant',
    );
  });

  it('cannot define a role with permissions the actor lacks', () => {
    const limitedAdmin = principalWith([
      grantAt({ key: 'ra', permissions: ['role.manage', 'project.read'] }, 'org'),
    ]);
    expect(canDefineRole(limitedAdmin, { permissions: ['project.read'] })).toBe(true);
    const decision = explainRoleDefinition(limitedAdmin, {
      permissions: ['project.read', 'social.publish'],
      participantOnly: ['task.update'],
    });
    expect(decision).toMatchObject({ allowed: false, reason: 'grant_exceeds_granter' });
    expect(decision.missingPermissions).toEqual(['social.publish', 'task.update']);
  });

  it('rejects client roles containing internal permissions', () => {
    expect(
      explainRoleDefinition(owner, {
        isClientRole: true,
        permissions: ['project.read', 'task.update'],
      }).reason,
    ).toBe('client_forbidden');
    expect(
      explainRoleDefinition(owner, {
        isClientRole: true,
        permissions: ['project.read'],
        participantOnly: ['task.update'],
      }).reason,
    ).toBe('client_forbidden');
    expect(
      canDefineRole(owner, { isClientRole: true, permissions: ['project.read', 'file.read'] }),
    ).toBe(true);
  });

  it('rejects malformed definitions', () => {
    expect(explainRoleDefinition(owner, null as never).reason).toBe('role_invalid');
    expect(explainRoleDefinition(owner, { permissions: 'x' } as never).reason).toBe('role_invalid');
    expect(
      explainRoleDefinition(owner, { permissions: [], participantOnly: 'x' } as never).reason,
    ).toBe('role_invalid');
  });

  it('denies suspended actors', () => {
    expect(
      canDefineRole(
        principalWith([grantAt('owner', 'org')], { status: 'suspended', userId: USER }),
        { permissions: [] },
      ),
    ).toBe(false);
  });
});
