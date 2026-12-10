import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from './catalog.js';
import {
  can,
  effectivePermissions,
  explain,
  grantCoversResource,
  isGrantExpired,
  normalizeResource,
  orgResource,
} from './evaluate.js';
import type { Permission } from './catalog.js';
import type { Grant, Principal, ResourceContext, RoleDefinition } from './types.js';
import {
  CHAIN,
  DEPT,
  ORG,
  OTHER_ORG,
  PROJECT,
  TASK,
  USER,
  WS,
  grantAt,
  principalWith,
  resourceAt,
} from './testing.fixtures.js';

const reader: RoleDefinition = { key: 'reader', permissions: ['project.read'] };

describe('deny by default', () => {
  it('denies a principal with no grants', () => {
    const decision = explain(principalWith([]), 'project.read', resourceAt());
    expect(decision).toMatchObject({ allowed: false, reason: 'no_matching_grant' });
  });

  it('allows through a covering grant and reports which one', () => {
    const decision = explain(
      principalWith([grantAt(reader, 'project')]),
      'project.read',
      resourceAt(),
    );
    expect(decision).toMatchObject({
      allowed: true,
      reason: 'granted',
      matchedGrant: {
        roleKey: 'reader',
        scopeType: 'project',
        scopeId: PROJECT,
        conditional: false,
      },
    });
  });

  it('denies unknown permissions even when a role lists them', () => {
    const role: RoleDefinition = { key: 'x', permissions: ['made.up'] };
    const decision = explain(
      principalWith([grantAt(role, 'org')]),
      'made.up' as Permission,
      resourceAt(),
    );
    expect(decision).toMatchObject({ allowed: false, reason: 'unknown_permission' });
  });

  it('ignores catalog-unknown strings in roles without widening anything', () => {
    const role: RoleDefinition = { key: 'x', permissions: ['*', 'project.*', 'admin'] };
    const p = principalWith([grantAt(role, 'org')]);
    expect(effectivePermissions(p, resourceAt())).toEqual([]);
  });
});

describe('membership state', () => {
  it.each(['suspended', 'removed', 'invited'] as const)(
    '%s denies everything with a clear reason',
    (status) => {
      const p = principalWith([grantAt('owner', 'org')], { status });
      expect(explain(p, 'project.read', resourceAt())).toMatchObject({
        allowed: false,
        reason: 'membership_not_active',
      });
    },
  );

  it('rejects unrecognized statuses', () => {
    const p = principalWith([grantAt('owner', 'org')], { status: 'ACTIVE' as never });
    expect(can(p, 'project.read', resourceAt())).toBe(false);
  });
});

describe('tenant boundary', () => {
  it('denies a resource of another organization with an explicit reason', () => {
    const p = principalWith([grantAt('owner', 'org')]);
    expect(explain(p, 'project.read', { organizationId: OTHER_ORG, scopes: [] })).toMatchObject({
      allowed: false,
      reason: 'organization_mismatch',
    });
  });

  it('does not let a grant that names a foreign org id apply at org scope', () => {
    const p = principalWith([grantAt('owner', 'org', OTHER_ORG)]);
    expect(can(p, 'project.read', resourceAt([]))).toBe(false);
  });

  it('does not let a grant on a foreign workspace id apply', () => {
    const p = principalWith([grantAt('owner', 'workspace', 'ws-foreign')]);
    expect(can(p, 'project.read', resourceAt())).toBe(false);
  });
});

describe('scope hierarchy', () => {
  it.each([
    ['org', true],
    ['workspace', true],
    ['department', true],
    ['project', true],
    ['resource', true],
  ] as const)('a %s grant covers the task whose ancestry includes it', (scope, expected) => {
    expect(can(principalWith([grantAt(reader, scope)]), 'project.read', resourceAt())).toBe(
      expected,
    );
  });

  it('a narrower grant never applies to a broader resource', () => {
    const p = principalWith([grantAt(reader, 'project')]);
    expect(can(p, 'project.read', resourceAt([{ type: 'department', id: DEPT }]))).toBe(false);
    expect(can(p, 'project.read', resourceAt([]))).toBe(false);
  });

  it('a grant on a sibling node does not apply', () => {
    const p = principalWith([grantAt(reader, 'project', 'proj-2')]);
    expect(can(p, 'project.read', resourceAt())).toBe(false);
  });

  it('supports resources outside any department (no dept in ancestry)', () => {
    const chain = [
      { type: 'workspace', id: WS },
      { type: 'project', id: PROJECT },
    ] as const;
    expect(
      can(principalWith([grantAt(reader, 'workspace')]), 'project.read', resourceAt(chain)),
    ).toBe(true);
    expect(
      can(principalWith([grantAt(reader, 'department')]), 'project.read', resourceAt(chain)),
    ).toBe(false);
  });

  it('chain order is irrelevant', () => {
    const shuffled = [...CHAIN].reverse();
    expect(
      can(principalWith([grantAt(reader, 'workspace')]), 'project.read', resourceAt(shuffled)),
    ).toBe(true);
  });

  it('unions several grants', () => {
    const writer: RoleDefinition = { key: 'writer', permissions: ['task.update'] };
    const p = principalWith([grantAt(reader, 'project'), grantAt(writer, 'resource')]);
    expect(can(p, 'project.read', resourceAt())).toBe(true);
    expect(can(p, 'task.update', resourceAt())).toBe(true);
    expect(can(p, 'task.delete', resourceAt())).toBe(false);
  });

  it('a permission pinned to org scope is ignored on narrower grants', () => {
    const role: RoleDefinition = { key: 'sneaky', permissions: ['org.manage'] };
    const p = principalWith([grantAt(role, 'project')]);
    expect(explain(p, 'org.manage', resourceAt())).toMatchObject({
      allowed: false,
      reason: 'permission_scope_too_narrow',
    });
    // and an org-scoped copy of the same role works
    expect(can(principalWith([grantAt(role, 'org')]), 'org.manage', resourceAt([]))).toBe(true);
  });

  it('a broader grant for the same permission rescues a too-narrow one', () => {
    const role: RoleDefinition = { key: 'r', permissions: ['org.manage'] };
    const p = principalWith([grantAt(role, 'project'), grantAt(role, 'org')]);
    expect(can(p, 'org.manage', resourceAt())).toBe(true);
  });
});

describe('participant-only permissions', () => {
  const role: RoleDefinition = { key: 'emp', permissions: [], participantOnly: ['task.update'] };
  const p = principalWith([grantAt(role, 'project')]);

  it('requires the user to be listed as a participant', () => {
    expect(explain(p, 'task.update', resourceAt())).toMatchObject({
      allowed: false,
      reason: 'participant_required',
    });
    expect(
      explain(p, 'task.update', resourceAt(CHAIN, { participantIds: ['other'] })),
    ).toMatchObject({
      allowed: false,
      reason: 'participant_required',
    });
  });

  it('allows participants and flags the match as conditional', () => {
    const decision = explain(p, 'task.update', resourceAt(CHAIN, { participantIds: [USER] }));
    expect(decision).toMatchObject({ allowed: true, matchedGrant: { conditional: true } });
  });

  it('an unconditional grant wins over the conditional one', () => {
    const both = principalWith([
      grantAt(role, 'project'),
      grantAt({ key: 'm', permissions: ['task.update'] }, 'project'),
    ]);
    expect(explain(both, 'task.update', resourceAt())).toMatchObject({
      allowed: true,
      matchedGrant: { conditional: false },
    });
  });

  it('ignores a malformed participant list entries but rejects a non-array', () => {
    expect(
      can(p, 'task.update', resourceAt(CHAIN, { participantIds: [USER, '', 5 as never] })),
    ).toBe(true);
    expect(can(p, 'task.update', resourceAt(CHAIN, { participantIds: USER as never }))).toBe(false);
  });
});

describe('grant expiry', () => {
  const now = new Date('2026-06-01T00:00:00Z');
  const withExpiry = (expiresAt: Grant['expiresAt']) =>
    principalWith([grantAt(reader, 'project', PROJECT, { expiresAt })]);

  it('honours future expiry, rejects past and present expiry', () => {
    expect(can(withExpiry('2026-06-02T00:00:00Z'), 'project.read', resourceAt(), { now })).toBe(
      true,
    );
    expect(can(withExpiry('2026-05-31T00:00:00Z'), 'project.read', resourceAt(), { now })).toBe(
      false,
    );
    expect(can(withExpiry(now), 'project.read', resourceAt(), { now })).toBe(false);
    expect(
      can(withExpiry(now.getTime() + 1000), 'project.read', resourceAt(), { now: now.getTime() }),
    ).toBe(true);
  });

  it('fails closed on unparseable expiry, treats null/undefined as no expiry', () => {
    expect(can(withExpiry('not a date'), 'project.read', resourceAt(), { now })).toBe(false);
    expect(can(withExpiry(null as never), 'project.read', resourceAt(), { now })).toBe(true);
    expect(can(withExpiry(undefined), 'project.read', resourceAt(), { now })).toBe(true);
    expect(isGrantExpired(grantAt(reader, 'org', ORG, { expiresAt: 'x' }), 0)).toBe(true);
  });

  it('defaults the clock to the current time', () => {
    expect(can(withExpiry(new Date(Date.now() - 1000)), 'project.read', resourceAt())).toBe(false);
    expect(can(withExpiry(new Date(Date.now() + 60_000)), 'project.read', resourceAt())).toBe(true);
  });
});

describe('malformed input fails closed and never throws', () => {
  const good = principalWith([grantAt(reader, 'org')]);

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['string', 'user-1'],
    ['no user', { ...good, userId: '' }],
    ['no org', { ...good, organizationId: '' }],
    ['bad membership type', { ...good, membershipType: 'admin' }],
    ['grants not an array', { ...good, grants: {} }],
    ['missing status', { ...good, status: undefined }],
  ])('principal: %s', (_name, principal) => {
    expect(explain(principal as never, 'project.read', resourceAt())).toMatchObject({
      allowed: false,
      reason: 'invalid_principal',
    });
  });

  it.each([
    ['null', null],
    ['no org', { scopes: [] }],
    ['scopes missing', { organizationId: ORG }],
    ['scopes not array', { organizationId: ORG, scopes: 'x' }],
    ['null entry', { organizationId: ORG, scopes: [null] }],
    ['bad scope type', { organizationId: ORG, scopes: [{ type: 'team', id: 'x' }] }],
    ['empty id', { organizationId: ORG, scopes: [{ type: 'project', id: '' }] }],
    [
      'duplicate type',
      {
        organizationId: ORG,
        scopes: [
          { type: 'project', id: 'a' },
          { type: 'project', id: 'b' },
        ],
      },
    ],
    ['org entry mismatch', { organizationId: ORG, scopes: [{ type: 'org', id: OTHER_ORG }] }],
    ['participants not array', { organizationId: ORG, scopes: [], participantIds: 'x' }],
  ])('resource: %s', (_name, resource) => {
    expect(explain(good, 'project.read', resource as never)).toMatchObject({
      allowed: false,
      reason: 'invalid_resource',
    });
  });

  it('accepts an explicit matching org entry in the chain', () => {
    expect(can(good, 'project.read', resourceAt([{ type: 'org', id: ORG }, ...CHAIN]))).toBe(true);
  });

  it('skips malformed grants but still honours valid ones', () => {
    const grants = [
      null,
      {},
      { role: null, scopeType: 'org', scopeId: ORG },
      { role: { key: 'x', permissions: 'project.read' }, scopeType: 'org', scopeId: ORG },
      {
        role: { key: 'x', permissions: ['project.read'], participantOnly: 'x' },
        scopeType: 'org',
        scopeId: ORG,
      },
      { role: reader, scopeType: 'galaxy', scopeId: ORG },
      { role: reader, scopeType: 'org', scopeId: '' },
      grantAt(reader, 'project'),
    ] as unknown as Grant[];
    const p = principalWith(grants);
    expect(can(p, 'project.read', resourceAt())).toBe(true);
    expect(can(principalWith(grants.slice(0, -1)), 'project.read', resourceAt())).toBe(false);
  });
});

describe('client restrictions in the evaluator', () => {
  it('explains client_forbidden for internal permissions', () => {
    const p = principalWith([grantAt('owner', 'project')], { membershipType: 'client' });
    expect(explain(p, 'task.update', resourceAt())).toMatchObject({
      allowed: false,
      reason: 'client_forbidden',
    });
  });

  it('a client grant above project scope is ignored', () => {
    const p = principalWith([grantAt('client', 'workspace')], { membershipType: 'client' });
    expect(can(p, 'project.read', resourceAt())).toBe(false);
  });

  it('a client grant at project scope allows its shared permissions', () => {
    const p = principalWith([grantAt('client', 'project')], { membershipType: 'client' });
    expect(effectivePermissions(p, resourceAt()).sort()).toEqual([
      'approval.decide',
      'approval.read',
      'client.portal_access',
      'comment.create',
      'file.read',
      'project.read',
    ]);
  });
});

describe('helpers', () => {
  it('effectivePermissions lists everything an owner holds at org level', () => {
    const owner = principalWith([grantAt('owner', 'org')]);
    const perms = effectivePermissions(owner, orgResource(ORG));
    expect(perms).toContain('role.manage');
    expect(perms).not.toContain('client.portal_access');
    expect(perms.length).toBe(PERMISSIONS.length - 1);
  });

  it('orgResource builds an org-level context', () => {
    expect(orgResource(ORG)).toEqual({ organizationId: ORG, scopes: [] });
  });

  it('normalizeResource and grantCoversResource expose the validated chain', () => {
    const n = normalizeResource(resourceAt())!;
    expect(n.byType.get('resource')).toBe(TASK);
    expect(n.byType.get('org')).toBe(ORG);
    expect(grantCoversResource(grantAt(reader, 'department'), n)).toBe(true);
    expect(grantCoversResource(grantAt(reader, 'department', 'x'), n)).toBe(false);
    expect(normalizeResource(undefined)).toBeUndefined();
  });

  it('does not mutate its inputs', () => {
    const principal: Principal = principalWith([grantAt('owner', 'org')]);
    const resource: ResourceContext = resourceAt();
    const before = JSON.stringify([principal, resource]);
    effectivePermissions(principal, resource);
    expect(JSON.stringify([principal, resource])).toBe(before);
  });
});
