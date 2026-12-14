import { describe, expect, it } from 'vitest';
import {
  CLIENT_PERMISSIONS,
  PERMISSIONS,
  PERMISSION_DEFINITIONS,
  STAFF_PERMISSIONS,
  getPermissionDefinition,
  isClientPermission,
  isPermission,
} from './catalog.js';
import {
  CLIENT_SAFE_PERMISSION_SET,
  DEFAULT_ROLES,
  DEFAULT_ROLE_KEYS,
  getDefaultRole,
} from './roles.js';
import { SCOPE_TYPES, isSameOrBroader, isScopeType, scopeRank } from './scope.js';
import { renderRbacMatrixMarkdown, RBAC_MATRIX_BEGIN, RBAC_MATRIX_END } from './matrix.js';
import { readFileSync } from 'node:fs';

describe('permission catalog', () => {
  it('covers the permissions named in the spec', () => {
    for (const name of [
      'project.read',
      'project.create',
      'project.update',
      'project.archive',
      'task.read',
      'task.create',
      'task.update',
      'task.assign',
      'task.transition',
      'approval.decide',
      'approval.manage_templates',
      'social.publish',
      'social.schedule',
      'social.connect_account',
      'report.read',
      'report.export',
      'role.manage',
      'member.invite',
      'member.suspend',
      'member.manage',
      'org.manage',
      'org.transfer_ownership',
      'audit.read',
      'audit.export',
      'timesheet.approve',
      'client.portal_access',
      'ai.use',
      'automation.manage',
      'automation.read',
      'automation.replay',
      'admin.settings',
    ]) {
      expect(isPermission(name), name).toBe(true);
    }
  });

  it('has unique dotted lowercase keys and descriptions', () => {
    for (const key of PERMISSIONS) {
      // Resource part may be snake_case (`support_access.*`, the prefix fixed by the phase-4 contract).
      expect(key).toMatch(/^[a-z]+(_[a-z]+)*\.[a-z_]+$/);
      expect(getPermissionDefinition(key).description.length).toBeGreaterThan(5);
    }
    expect(new Set(PERMISSIONS).size).toBe(PERMISSIONS.length);
  });

  it('rejects non-catalog values, including prototype keys', () => {
    for (const value of [
      'nope',
      '',
      'toString',
      '__proto__',
      'constructor',
      null,
      undefined,
      3,
      {},
    ]) {
      expect(isPermission(value)).toBe(false);
    }
  });

  it('splits audiences consistently', () => {
    expect(CLIENT_PERMISSIONS.every((p) => isClientPermission(p))).toBe(true);
    expect(STAFF_PERMISSIONS).not.toContain('client.portal_access');
    expect(CLIENT_PERMISSIONS).not.toContain('role.manage');
    expect(CLIENT_PERMISSIONS).not.toContain('task.read');
    expect(Object.isFrozen(PERMISSIONS)).toBe(true);
  });

  it('keeps org-level administration pinned to org scope', () => {
    for (const p of [
      'org.manage',
      'org.transfer_ownership',
      'role.manage',
      'audit.read',
      'audit.export',
      'admin.settings',
      'integration.manage',
      'ai.manage_policy',
      'settings.manage',
      'support_access.manage',
      'legal_hold.manage',
    ] as const) {
      expect(PERMISSION_DEFINITIONS[p].narrowestScope).toBe('org');
    }
  });
});

describe('scopes', () => {
  it('orders org > workspace > department > project > resource', () => {
    expect(SCOPE_TYPES.map(scopeRank)).toEqual([0, 1, 2, 3, 4]);
    expect(isSameOrBroader('org', 'project')).toBe(true);
    expect(isSameOrBroader('project', 'project')).toBe(true);
    expect(isSameOrBroader('resource', 'project')).toBe(false);
    expect(isScopeType('team')).toBe(false);
    expect(scopeRank(42)).toBe(-1);
  });
});

describe('default roles', () => {
  it('defines every spec role', () => {
    expect([...DEFAULT_ROLE_KEYS]).toEqual([
      'owner',
      'executive',
      'department_manager',
      'project_manager',
      'team_lead',
      'employee',
      'marketing_manager',
      'creator_designer',
      'publisher',
      'client',
    ]);
    expect(getDefaultRole('owner')).toBe(DEFAULT_ROLES.owner);
  });

  it.each(DEFAULT_ROLE_KEYS)(
    '%s only references catalog permissions, without duplicates',
    (key) => {
      const role = DEFAULT_ROLES[key];
      for (const p of [...role.permissions, ...role.participantOnly])
        expect(isPermission(p)).toBe(true);
      expect(new Set(role.permissions).size).toBe(role.permissions.length);
      expect(role.permissions.filter((p) => role.participantOnly.includes(p))).toEqual([]);
      expect(Object.isFrozen(role.permissions)).toBe(true);
    },
  );

  it('never lists a permission that would be inert at one of its own grantable scopes', () => {
    const inert: string[] = [];
    for (const key of DEFAULT_ROLE_KEYS) {
      const role = DEFAULT_ROLES[key];
      for (const scope of role.grantableScopes) {
        for (const p of [...role.permissions, ...role.participantOnly]) {
          if (scopeRank(scope) > scopeRank(PERMISSION_DEFINITIONS[p].narrowestScope)) {
            inert.push(`${key}@${scope}:${p}`);
          }
        }
      }
    }
    expect(inert).toEqual([]);
  });

  it('keeps the client role to client-safe permissions and client scopes', () => {
    const client = DEFAULT_ROLES.client;
    expect(client.isClientRole).toBe(true);
    expect(client.permissions.every((p) => CLIENT_SAFE_PERMISSION_SET.has(p))).toBe(true);
    expect(client.grantableScopes).toEqual(['project', 'resource']);
    for (const key of DEFAULT_ROLE_KEYS) {
      if (key !== 'client') expect(DEFAULT_ROLES[key].isClientRole).toBeUndefined();
    }
  });

  it('gives owner every staff permission', () => {
    expect([...DEFAULT_ROLES.owner.permissions].sort()).toEqual([...STAFF_PERMISSIONS].sort());
  });

  it('never lets a non-owner role carry org-only administration', () => {
    for (const key of DEFAULT_ROLE_KEYS) {
      if (key === 'owner') continue;
      for (const p of [
        'org.manage',
        'org.transfer_ownership',
        'role.manage',
        'admin.settings',
        'audit.read',
        'integration.manage',
        'ai.manage_policy',
        'settings.manage',
        'support_access.manage',
        'legal_hold.manage',
      ] as const) {
        expect(DEFAULT_ROLES[key].permissions).not.toContain(p);
      }
    }
  });
});

describe('docs/rbac-matrix.md', () => {
  it('embeds the matrix generated from the code', () => {
    const doc = readFileSync(
      new URL('../../../docs/rbac-matrix.md', import.meta.url),
      'utf8',
    ).replace(/\r\n/g, '\n');
    const start = doc.indexOf(RBAC_MATRIX_BEGIN);
    const end = doc.indexOf(RBAC_MATRIX_END);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const block = doc.slice(start + RBAC_MATRIX_BEGIN.length, end).trim();
    expect(block).toBe(renderRbacMatrixMarkdown());
  });
});
