import { describe, expect, it } from 'vitest';
import type { ApiMe, ApiMembership } from './api';
import {
  chooseOrganizationId,
  colorFor,
  initialsOf,
  roleIdOf,
  toIdentityContext,
  toSession,
} from './session-mapper';

const labels = {
  membershipSuspended: 'Membership suspended',
  organizationUnavailable: 'Organization unavailable',
};
const opts = { locale: 'en' as const, csrfToken: 'csrf-1', labels };
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

const membership = (id: string, over: Partial<ApiMembership> = {}): ApiMembership => ({
  organizationId: id,
  organizationName: `Org ${id.slice(0, 1)}`,
  organizationSlug: `org-${id.slice(0, 1)}`,
  organizationStatus: 'active',
  membershipId: `m-${id}`,
  status: 'active',
  roles: [{ key: 'employee', name: 'Employee' }],
  memberCount: 5,
  ...over,
});

const me = (memberships: ApiMembership[], active: ApiMe['activeOrganization'] = null): ApiMe => ({
  user: { id: 'u1', email: 'ana@example.test', displayName: 'Ana Ali', locale: 'en' },
  identity: { issuer: 'http://idp', subject: 's' },
  memberships,
  activeOrganization: active,
  activeOrganizationError: null,
});

describe('helpers', () => {
  it('builds initials from the first two words (unicode safe)', () => {
    expect(initialsOf('Ana Ali')).toBe('AA');
    expect(initialsOf('  nile   digital agency ')).toBe('ND');
    expect(initialsOf('Plan')).toBe('P');
    expect(initialsOf('وكالة النيل')).toBe('وا');
    expect(initialsOf('')).toBe('?');
  });

  it('picks a stable colour', () => {
    expect(colorFor(A)).toBe(colorFor(A));
    expect(colorFor(A)).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('maps role keys by authority', () => {
    expect(roleIdOf(['employee', 'owner'])).toBe('owner');
    expect(roleIdOf(['project_manager'])).toBe('manager');
    expect(roleIdOf(['creator'])).toBe('publisher');
    expect(roleIdOf(['client'])).toBe('client');
    expect(roleIdOf(['custom-role'])).toBe('employee');
    expect(roleIdOf([])).toBe('employee');
  });
});

describe('chooseOrganizationId', () => {
  it('honours a valid stored choice', () => {
    expect(chooseOrganizationId([membership(A), membership(B)], B)).toBe(B);
  });
  it('ignores a stored choice that is not a usable membership', () => {
    expect(chooseOrganizationId([membership(A), membership(B, { status: 'suspended' })], B)).toBe(
      A,
    ); // falls back to the only usable one
    expect(
      chooseOrganizationId(
        [membership(A), membership(B), membership(C, { status: 'suspended' })],
        C,
      ),
    ).toBeNull();
    expect(chooseOrganizationId([membership(A)], C)).toBe(A);
  });
  it('picks the only usable organization', () => {
    expect(
      chooseOrganizationId([membership(A), membership(B, { status: 'suspended' })], undefined),
    ).toBe(A);
  });
  it('asks the user to choose when several are usable', () => {
    expect(chooseOrganizationId([membership(A), membership(B)], undefined)).toBeNull();
  });
  it('has nothing to choose without memberships', () => {
    expect(chooseOrganizationId([], A)).toBeNull();
  });
  it('never offers an archived or suspended organization', () => {
    expect(
      chooseOrganizationId([membership(A, { organizationStatus: 'suspended' })], A),
    ).toBeNull();
  });
});

describe('toIdentityContext', () => {
  it('lists organizations, flags the unusable ones with a reason, and detects owners', () => {
    const ctx = toIdentityContext(
      me([
        membership(A, { roles: [{ key: 'owner', name: 'Owner' }] }),
        membership(B, { status: 'suspended' }),
        membership(C, { organizationStatus: 'archived' }),
      ]),
      undefined,
      opts,
    );
    expect(ctx.mock).toBe(false);
    expect(ctx.isOwner).toBe(true);
    expect(ctx.currentId).toBe(A);
    expect(ctx.organizations.map((o) => [o.id, o.status])).toEqual([
      [A, 'active'],
      [B, 'suspended'],
      [C, 'suspended'],
    ]);
    expect(ctx.organizations[1]!.suspendedReason).toBe('Membership suspended');
    expect(ctx.organizations[2]!.suspendedReason).toBe('Organization unavailable');
    expect(ctx.organizations[0]).toMatchObject({ initials: 'O1', members: 5, roleLabel: 'Owner' });
    expect(ctx.csrfToken).toBe('csrf-1');
  });

  it('is not an owner when the owner role belongs to a suspended membership', () => {
    const ctx = toIdentityContext(
      me([membership(A, { status: 'suspended', roles: [{ key: 'owner', name: 'Owner' }] })]),
      undefined,
      opts,
    );
    expect(ctx.isOwner).toBe(false);
  });
});

describe('toSession', () => {
  const active = (
    over: Partial<NonNullable<ApiMe['activeOrganization']>> = {},
  ): NonNullable<ApiMe['activeOrganization']> => ({
    organizationId: A,
    membershipId: `m-${A}`,
    membershipType: 'internal',
    roles: [{ key: 'project_manager', name: 'Project Manager' }],
    permissions: ['project.read', 'project.update', 'timesheet.log'],
    ...over,
  });

  it('exposes the tenant feature flags, defaulting to the platform defaults', () => {
    const m = me([membership(A)], active());
    expect(toSession(m, A, opts)?.featureFlags).toEqual(['automation', 'ai', 'procedures']);
    expect(toSession(m, A, { ...opts, featureFlags: ['ai'] })?.featureFlags).toEqual(['ai']);
    expect(toSession(m, A, { ...opts, featureFlags: [] })?.featureFlags).toEqual([]);
  });

  it('builds a session from the API-confirmed organization', () => {
    const s = toSession(
      me(
        [membership(A, { roles: [{ key: 'project_manager', name: 'Project Manager' }] })],
        active(),
      ),
      A,
      opts,
    )!;
    expect(s.mock).toBe(false);
    expect(s.organization.id).toBe(A);
    expect(s.role).toBe('manager');
    expect(s.roleLabel).toBe('Project Manager');
    expect(s.roles).toEqual([]);
    expect(s.user).toMatchObject({
      id: 'u1',
      name: 'Ana Ali',
      title: 'Project Manager',
      initials: 'AA',
    });
    expect(s.permissions).toEqual(
      expect.arrayContaining(['project.read', 'project.manage', 'time.log']),
    );
    expect(s.csrfToken).toBe('csrf-1');
  });

  it('offers the pages of permissions held only at a narrower scope (a department Employee)', () => {
    const s = toSession(
      me(
        [membership(A, { roles: [{ key: 'employee', name: 'Employee' }] })],
        active({ permissions: [], scopedPermissions: ['project.read', 'task.read'] }),
      ),
      A,
      opts,
    )!;
    expect(s.permissions).toEqual(expect.arrayContaining(['project.read', 'task.read']));
    expect(s.permissions).not.toContain('role.manage');
  });

  it('is null when the API did not confirm an active organization', () => {
    expect(toSession(me([membership(A)], null), A, opts)).toBeNull();
  });

  it('is null when the confirmed organization is not in the membership list (inconsistent response)', () => {
    expect(toSession(me([membership(B)], active()), A, opts)).toBeNull();
  });

  it('limits clients to portal permissions', () => {
    const s = toSession(
      me(
        [membership(A, { roles: [{ key: 'client', name: 'Client' }] })],
        active({
          membershipType: 'client',
          roles: [{ key: 'client', name: 'Client' }],
          permissions: ['client.portal_access', 'project.read'],
        }),
      ),
      A,
      opts,
    )!;
    expect(s.role).toBe('client');
    expect(s.permissions).toEqual(['portal.decide', 'portal.read']);
  });
});
