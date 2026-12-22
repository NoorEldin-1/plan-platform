import { describe, expect, it } from 'vitest';
import { PERMISSIONS, DEFAULT_ROLES, can, orgResource } from '@plan/permissions';
import { NAV_ITEMS, visibleNav } from './nav';
import { toUiPermissions } from './permission-keys';

const orgId = '11111111-1111-4111-8111-111111111111';
const effective = (role: keyof typeof DEFAULT_ROLES) =>
  PERMISSIONS.filter((p) =>
    can(
      {
        userId: 'u',
        organizationId: orgId,
        status: 'active',
        membershipType: role === 'client' ? 'client' : 'internal',
        grants: [{ role: DEFAULT_ROLES[role], scopeType: 'org', scopeId: orgId }],
      },
      p,
      orgResource(orgId),
    ),
  );
const nav = (role: keyof typeof DEFAULT_ROLES) =>
  visibleNav(
    NAV_ITEMS,
    toUiPermissions(effective(role), { membershipType: role === 'client' ? 'client' : 'internal' }),
    false,
  ).map((i) => i.id);

describe('toUiPermissions', () => {
  it('passes engine permissions through and adds the UI aliases', () => {
    const ui = toUiPermissions(['project.read', 'timesheet.log', 'social.read']);
    expect(ui).toEqual(
      expect.arrayContaining([
        'project.read',
        'timesheet.log',
        'time.log',
        'social.read',
        'studio.read',
      ]),
    );
  });

  it('limits client memberships to the portal', () => {
    expect(
      toUiPermissions(['project.read', 'client.portal_access', 'file.read'], {
        membershipType: 'client',
      }),
    ).toEqual(['portal.decide', 'portal.read']);
    expect(toUiPermissions(['project.read'], { membershipType: 'client' })).toEqual([]);
  });

  it('adds nothing for nothing', () => {
    expect(toUiPermissions([])).toEqual([]);
  });

  it('grants no alias without one of its sources', () => {
    const ui = toUiPermissions(['project.read']);
    expect(ui).not.toContain('org.settings');
    expect(ui).not.toContain('project.manage');
  });

  it('is deterministic and de-duplicated', () => {
    expect(toUiPermissions(['b', 'a', 'a'])).toEqual(['a', 'b']);
  });
});

describe('navigation for the real default roles', () => {
  it('owner sees the whole product', () => {
    const owner = nav('owner');
    for (const id of [
      'projects',
      'approvals',
      'time',
      'studio',
      'reports',
      'organization',
      'admin',
      'automation',
    ]) {
      expect(owner).toContain(id);
    }
  });

  it('employee sees work items but no administration', () => {
    const e = nav('employee');
    // The Studio holds the files of the projects they can open, so everyone who reads files has it.
    expect(e).toEqual(expect.arrayContaining(['home', 'projects', 'time', 'studio']));
    for (const hidden of ['admin', 'organization', 'automation', 'reports'])
      expect(e).not.toContain(hidden);
  });

  it('client sees nothing beyond the open items', () => {
    expect(nav('client')).toEqual(['home']);
  });
});
