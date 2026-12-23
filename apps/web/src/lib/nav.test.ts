import { describe, expect, it } from 'vitest';
import { MOCK_ROLES } from './session-model';
import { DEFAULT_ENABLED_FEATURE_FLAGS } from './feature-flags';
import {
  NAV_ITEMS,
  activeNavId,
  featureForPath,
  isKnownPlaceholder,
  permissionForPath,
  visibleNav,
} from './nav';

const perms = (id: string) => MOCK_ROLES.find((r) => r.id === id)!.permissions;
const ids = (role: string) => visibleNav(NAV_ITEMS, perms(role)).map((i) => i.id);

describe('visibleNav', () => {
  it('owner (wildcard) sees everything, in order', () => {
    const owner = ids('owner');
    // All but the pages whose feature is off by default.
    expect(owner).toHaveLength(
      NAV_ITEMS.filter((n) => !n.feature || DEFAULT_ENABLED_FEATURE_FLAGS.includes(n.feature))
        .length,
    );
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

  it('manager sees organization but not admin', () => {
    const m = ids('manager');
    expect(m).toContain('organization');
    expect(m).not.toContain('admin');
  });

  it('automation needs automation.read or automation.manage (task 4.2), not project.manage', () => {
    const only = (permission: string) => visibleNav(NAV_ITEMS, [permission]).map((i) => i.id);
    expect(only('project.manage')).not.toContain('automation');
    expect(only('automation.read')).toContain('automation');
    expect(only('automation.manage')).toContain('automation');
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

describe('AI nav (task 4.4)', () => {
  it('needs ai.use (and the ai flag), not just project.read', () => {
    const only = (permission: string) =>
      visibleNav(NAV_ITEMS, [permission], false, ['ai']).map((i) => i.id);
    expect(only('project.read')).not.toContain('ai');
    expect(only('ai.use')).toContain('ai');
    expect(visibleNav(NAV_ITEMS, ['ai.use'], false, []).map((i) => i.id)).not.toContain('ai');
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
    expect(permissionForPath('/admin/settings')).toEqual([
      'settings.manage',
      'ai.manage_policy',
      'integration.manage',
    ]);
    expect(permissionForPath('/notifications')).toBeUndefined();
  });
});

describe('feature flagged nav (task 4.6a)', () => {
  const owner = ['*'];
  const withFlags = (flags?: string[]) =>
    visibleNav(NAV_ITEMS, owner, false, flags).map((i) => i.id);

  it('hides automation and ai when their flags are off, and shows them when on', () => {
    expect(withFlags(['automation', 'ai'])).toEqual(expect.arrayContaining(['automation', 'ai']));
    expect(withFlags(['automation'])).not.toContain('ai');
    expect(withFlags(['automation'])).toContain('automation');
    expect(withFlags(['ai'])).not.toContain('automation');
    const none = withFlags([]);
    expect(none).not.toContain('automation');
    expect(none).not.toContain('ai');
  });

  it('shows chat only when its flag is on, right after the personal work', () => {
    expect(withFlags([])).not.toContain('chat');
    expect(withFlags(['chat']).slice(0, 3)).toEqual(['home', 'mywork', 'chat']);
  });

  it('never hides unflagged entries', () => {
    const none = withFlags([]);
    for (const id of ['home', 'projects', 'reports', 'knowledge', 'admin', 'audit']) {
      expect(none).toContain(id);
    }
  });

  it('never fails open: omitted flags mean the platform defaults, not "everything on"', () => {
    const noFlags = visibleNav(NAV_ITEMS, owner, false).map((i) => i.id);
    expect(noFlags).toEqual(expect.arrayContaining(['automation', 'ai']));
    // Defaults are the contract defaults; a flag that is off by default would stay hidden.
    expect(DEFAULT_ENABLED_FEATURE_FLAGS).not.toContain('ai.external_providers');
    expect(
      visibleNav([{ ...NAV_ITEMS[0]!, id: 'x', feature: 'search.meilisearch' }], owner, false).map(
        (i) => i.id,
      ),
    ).toEqual([]);
  });

  it('maps a pathname to its flag', () => {
    expect(featureForPath('/ai')).toBe('ai');
    expect(featureForPath('/ai/chat')).toBe('ai');
    expect(featureForPath('/automation/rules')).toBe('automation');
    expect(featureForPath('/projects')).toBeUndefined();
    expect(featureForPath('/nope')).toBeUndefined();
  });

  it('flags never grant access: permission is still required', () => {
    expect(visibleNav(NAV_ITEMS, [], false, ['automation', 'ai']).map((i) => i.id)).not.toContain(
      'ai',
    );
  });

  it('flagged entries use known feature keys', () => {
    const flagged = NAV_ITEMS.filter((i) => i.feature).map((i) => [i.id, i.feature]);
    expect(flagged).toEqual([
      ['chat', 'chat'],
      ['automation', 'automation'],
      ['ai', 'ai'],
      ['procedures', 'procedures'],
    ]);
  });
});

describe('admin entry target (task 4.6b)', () => {
  it('links to the first admin page the user may open', () => {
    const href = (g: string[]) =>
      visibleNav(NAV_ITEMS, g, false).find((i) => i.id === 'admin')?.href;
    expect(href(['settings.manage'])).toBe('/admin/settings');
    expect(href(['ai.manage_policy'])).toBe('/admin/settings');
    expect(href(['integration.manage'])).toBe('/admin/integrations');
    expect(href(['*'])).toBe('/admin/settings');
  });
});
