import { describe, expect, it } from 'vitest';
import { MOCK_ROLES } from './session-model';
import { NAV_ITEMS, activeNavId, isKnownPlaceholder, permissionForPath, visibleNav } from './nav';

const perms = (id: string) => MOCK_ROLES.find((r) => r.id === id)!.permissions;
const ids = (role: string) => visibleNav(NAV_ITEMS, perms(role)).map((i) => i.id);

describe('visibleNav', () => {
  it('owner (wildcard) sees everything, in order', () => {
    const owner = ids('owner');
    expect(owner).toHaveLength(NAV_ITEMS.length);
    expect(owner[0]).toBe('home');
    expect(owner.at(-1)).toBe('components');
  });

  it('employee does not see admin, organization, automation or reports', () => {
    const e = ids('employee');
    for (const hidden of ['admin', 'organization', 'automation', 'reports', 'studio'])
      expect(e).not.toContain(hidden);
    expect(e).toContain('approvals');
    expect(e).toContain('projects');
    expect(e).toContain('time');
  });

  it('manager sees automation and organization but not admin', () => {
    const m = ids('manager');
    expect(m).toContain('automation');
    expect(m).toContain('organization');
    expect(m).not.toContain('admin');
  });

  it('client sees only the open items', () => {
    expect(ids('client')).toEqual(['home', 'components']);
  });
});

describe('goals and knowledge nav (task 3.13)', () => {
  it('each item needs its own permission, not just project.read', () => {
    const only = (permission: string) => visibleNav(NAV_ITEMS, [permission]).map((i) => i.id);
    expect(only('project.read')).not.toContain('goals');
    expect(only('project.read')).not.toContain('knowledge');
    expect(only('goal.read')).toContain('goals');
    expect(only('knowledge.read')).toEqual(expect.arrayContaining(['knowledge', 'files']));
  });
});

describe('activeNavId / placeholders', () => {
  it('matches the section of a nested path', () => {
    expect(activeNavId(NAV_ITEMS, '/dashboard')).toBe('home');
    expect(activeNavId(NAV_ITEMS, '/projects/p1/board')).toBe('projects');
    expect(activeNavId(NAV_ITEMS, '/organization/roles')).toBe('organization');
    expect(activeNavId(NAV_ITEMS, '/components')).toBe('components');
    expect(activeNavId(NAV_ITEMS, '/nope')).toBeUndefined();
  });

  it('knows which paths are placeholders and their required permission', () => {
    expect(isKnownPlaceholder('/projects')).toBe(true);
    expect(isKnownPlaceholder('/projects/p1/board')).toBe(true);
    expect(isKnownPlaceholder('/totally/unknown')).toBe(false);
    expect(permissionForPath('/admin/settings')).toBe('org.settings');
    expect(permissionForPath('/notifications')).toBeUndefined();
  });
});
