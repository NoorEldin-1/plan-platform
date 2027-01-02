import { DEFAULT_ROLES } from '@plan/permissions';
import { describe, expect, it } from 'vitest';
import { invitableRoles, inviteScopesFor, isGuestRole } from './invite-scopes';

const toKind = (s: string) => (s === 'org' ? 'organization' : s);

describe('inviteScopesFor', () => {
  it('matches the catalog of record for every system role (invitable scopes only)', () => {
    for (const role of Object.values(DEFAULT_ROLES)) {
      if (role.key === 'owner') continue;
      const expected = role.grantableScopes
        .map(toKind)
        .filter((s) => ['organization', 'workspace', 'department'].includes(s));
      expect(
        [
          ...inviteScopesFor({ id: role.key, key: role.key, name: role.name, isSystem: true }),
        ].sort(),
        role.key,
      ).toEqual(expected.sort());
    }
  });

  it('treats the seeded creator key as the Creator / Designer role', () => {
    expect(
      inviteScopesFor({ id: 'c', key: 'creator', name: 'Creator / Designer', isSystem: true }),
    ).toEqual(['organization', 'workspace', 'department']);
  });

  it('never offers owner, and lets custom roles pick any supported scope', () => {
    expect(inviteScopesFor({ id: '1', key: 'owner', name: 'Owner', isSystem: true })).toEqual([]);
    expect(inviteScopesFor({ id: '2', key: 'auditor', name: 'Auditor', isSystem: false })).toEqual([
      'organization',
      'workspace',
      'department',
    ]);
  });

  it('filters roles that cannot be invited (owner, project/resource only)', () => {
    const roles = ['owner', 'executive', 'project_manager', 'client', 'employee'].map((key) => ({
      id: key,
      key,
      name: key,
      isSystem: true,
    }));
    expect(invitableRoles(roles).map((r) => r.key)).toEqual(['executive', 'employee']);
  });
});

describe('invitableRoles for somebody who is no owner', () => {
  it('offers Employee only, never a custom role that borrows its key', () => {
    const role = (key: string, isSystem = true) => ({ id: key, key, name: key, isSystem });
    const roles = [
      role('executive'),
      role('marketing_manager'),
      role('team_lead'),
      role('employee'),
      role('auditor', false),
      { ...role('employee', false), id: 'fake' },
    ];
    expect(invitableRoles(roles, { byOwner: false }).map((r) => r.id)).toEqual(['employee']);
  });
});

describe('isGuestRole', () => {
  it('is the system client role or any role that opens the client portal', () => {
    expect(isGuestRole({ id: '1', key: 'client', name: 'Client', isSystem: true })).toBe(true);
    expect(
      isGuestRole({
        id: '2',
        key: 'external',
        name: 'External',
        isSystem: false,
        permissions: ['project.read', 'client.portal_access'],
      }),
    ).toBe(true);
    expect(isGuestRole({ id: '3', key: 'employee', name: 'Employee', isSystem: true })).toBe(false);
    // A custom role that merely reuses the key "client" is judged by its permissions.
    expect(
      isGuestRole({ id: '4', key: 'client', name: 'Client', isSystem: false, permissions: [] }),
    ).toBe(false);
  });
});
