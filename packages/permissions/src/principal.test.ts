import { can, orgResource } from './evaluate.js';
import { isActiveOwner } from './owners.js';
import { DEFAULT_ROLES } from './roles.js';
import { describe, expect, it } from 'vitest';
import { toPrincipal, type MembershipRecord } from './principal.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const MEMBERSHIP = '33333333-3333-4333-8333-333333333333';

function membership(
  grants: MembershipRecord['grants'],
  over: Partial<MembershipRecord> = {},
): MembershipRecord {
  return { id: MEMBERSHIP, organizationId: ORG, userId: USER, status: 'active', grants, ...over };
}

const grant = (
  key: string,
  opts: {
    isSystem?: boolean;
    permissions?: string[];
    scopeType?: string;
    scopeId?: string | null;
    name?: string;
  } = {},
): MembershipRecord['grants'][number] => ({
  id: `grant-${key}`,
  scopeType: opts.scopeType ?? 'organization',
  scopeId: opts.scopeId ?? null,
  role: {
    key,
    name: opts.name ?? key,
    isSystem: opts.isSystem ?? true,
    permissions: (opts.permissions ?? []).map((p) => ({ permission: { key: p } })),
  },
});

describe('toPrincipal', () => {
  it('maps identity, membership and status', () => {
    const p = toPrincipal(membership([grant('owner')]));
    expect(p).toMatchObject({
      userId: USER,
      organizationId: ORG,
      membershipId: MEMBERSHIP,
      status: 'active',
      membershipType: 'internal',
    });
  });

  it('a stated support type keeps the granted permissions and is never an owner or a project reader', () => {
    const p = toPrincipal(
      membership([
        grant('support_access', {
          isSystem: false,
          permissions: ['project.read', 'org.transfer_ownership'],
        }),
      ]),
      { membershipType: 'support' },
    );
    expect(p.membershipType).toBe('support');
    expect(can(p, 'project.read', orgResource(ORG))).toBe(true);
    expect(can(p, 'audit.read', orgResource(ORG))).toBe(false);
    expect(isActiveOwner(p)).toBe(false);
  });

  it('maps the organization scope to the engine "org" scope pinned to the organization id', () => {
    const p = toPrincipal(membership([grant('owner')]));
    expect(p.grants).toHaveLength(1);
    expect(p.grants[0]).toMatchObject({ scopeType: 'org', scopeId: ORG });
  });

  it('keeps other scopes as they are', () => {
    const p = toPrincipal(
      membership([grant('employee', { scopeType: 'project', scopeId: 'p-1' })]),
    );
    expect(p.grants[0]).toMatchObject({ scopeType: 'project', scopeId: 'p-1' });
  });

  it('uses the catalog-of-record definition for system roles (including participant-only rules)', () => {
    const p = toPrincipal(membership([grant('employee', { permissions: ['task.read'] })]));
    expect(p.grants[0]!.role.permissions).toEqual(DEFAULT_ROLES.employee.permissions);
    expect(p.grants[0]!.role.participantOnly).toEqual(DEFAULT_ROLES.employee.participantOnly);
  });

  it('aliases the seed key "creator" to the engine role creator_designer', () => {
    const p = toPrincipal(membership([grant('creator')]));
    expect(p.grants[0]!.role.key).toBe('creator_designer');
  });

  it('owner can manage the organization, employee cannot', () => {
    const owner = toPrincipal(membership([grant('owner')]));
    const employee = toPrincipal(membership([grant('employee')]));
    expect(can(owner, 'role.manage', orgResource(ORG))).toBe(true);
    expect(can(employee, 'role.manage', orgResource(ORG))).toBe(false);
  });

  it('uses the stored role_permissions for custom roles', () => {
    const p = toPrincipal(
      membership([
        grant('auditor', { isSystem: false, permissions: ['audit.read', 'not.in.catalog'] }),
      ]),
    );
    expect(p.grants[0]!.role.permissions).toEqual(['audit.read', 'not.in.catalog']);
    expect(can(p, 'audit.read', orgResource(ORG))).toBe(true);
    // unknown catalog entries can never widen access
    expect(can(p, 'role.manage', orgResource(ORG))).toBe(false);
  });

  it('a custom role named like a system role does not inherit the system definition', () => {
    const p = toPrincipal(
      membership([grant('owner', { isSystem: false, permissions: ['project.read'] })]),
    );
    expect(can(p, 'role.manage', orgResource(ORG))).toBe(false);
    expect(can(p, 'project.read', orgResource(ORG))).toBe(true);
  });

  it('classifies a membership holding only client roles as a client membership', () => {
    expect(toPrincipal(membership([grant('client')])).membershipType).toBe('client');
    expect(toPrincipal(membership([grant('client'), grant('employee')])).membershipType).toBe(
      'internal',
    );
  });

  it('has no grants (and therefore no access) when every grant is revoked or missing', () => {
    const p = toPrincipal(membership([]));
    expect(p.grants).toEqual([]);
    expect(can(p, 'project.read', orgResource(ORG))).toBe(false);
  });

  it('drops grants with an unknown scope type rather than guessing', () => {
    const p = toPrincipal(membership([grant('owner', { scopeType: 'galaxy', scopeId: 'x' })]));
    expect(p.grants).toEqual([]);
  });
});
