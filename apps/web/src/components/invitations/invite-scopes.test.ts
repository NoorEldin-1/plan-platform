import { DEFAULT_ROLES } from '@plan/permissions';
import { describe, expect, it } from 'vitest';
import { invitableRoles, inviteScopesFor } from './invite-scopes';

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
