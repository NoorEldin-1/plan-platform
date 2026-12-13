import { describe, expect, it } from 'vitest';
import {
  isPlatformOperator,
  loadSupportAccessConfig,
  SUPPORT_SCOPABLE_PERMISSIONS,
} from './support-access.config.js';
import { SupportAccessResolver } from './support-access.access.js';
import { auditUnavailable } from './support-access.errors.js';
import { approveSupportRequestBody, createSupportRequestBody } from './support-access.schemas.js';

describe('support access configuration', () => {
  it('defaults to 8 hours and the plan-platform-ops realm role, and caps at 72 hours', () => {
    expect(loadSupportAccessConfig({})).toEqual({ maxHours: 8, operatorRole: 'plan-platform-ops' });
    expect(loadSupportAccessConfig({ SUPPORT_ACCESS_MAX_HOURS: '72' }).maxHours).toBe(72);
    for (const bad of ['0', '73', '2.5', 'x']) {
      expect(() => loadSupportAccessConfig({ SUPPORT_ACCESS_MAX_HOURS: bad })).toThrow();
    }
  });

  it('only read permissions can ever be granted (never a write or administration permission)', () => {
    expect(SUPPORT_SCOPABLE_PERMISSIONS).toContain('project.read');
    expect(SUPPORT_SCOPABLE_PERMISSIONS).toContain('task.read');
    expect(SUPPORT_SCOPABLE_PERMISSIONS).toContain('audit.read');
    for (const p of SUPPORT_SCOPABLE_PERMISSIONS) expect(p).toMatch(/\.read(_[a-z_]+)?$/);
    for (const p of [
      'org.manage',
      'role.manage',
      'support_access.manage',
      'task.update',
      'audit.export',
    ]) {
      expect(SUPPORT_SCOPABLE_PERMISSIONS).not.toContain(p);
    }
    expect(SUPPORT_SCOPABLE_PERMISSIONS).not.toContain('client.portal_access');
  });

  it('recognises a platform operator only from the realm role claim', () => {
    expect(
      isPlatformOperator({ realm_access: { roles: ['plan-platform-ops'] } }, 'plan-platform-ops'),
    ).toBe(true);
    expect(isPlatformOperator({ realm_access: { roles: ['other'] } }, 'plan-platform-ops')).toBe(
      false,
    );
    expect(isPlatformOperator({ roles: ['plan-platform-ops'] }, 'plan-platform-ops')).toBe(false);
    expect(
      isPlatformOperator({ realm_access: { roles: 'plan-platform-ops' } }, 'plan-platform-ops'),
    ).toBe(false);
    expect(isPlatformOperator({}, 'plan-platform-ops')).toBe(false);
  });
});

describe('support access request bodies', () => {
  const ok = {
    organizationId: '00000000-0000-4000-8000-000000000001',
    reason: 'Ticket 42',
    scope: ['project.read'],
    hours: 4,
  };
  it('accepts a well-formed request and rejects anything else', () => {
    expect(createSupportRequestBody.safeParse(ok).success).toBe(true);
    for (const bad of [
      { ...ok, hours: 0 },
      { ...ok, hours: 73 },
      { ...ok, reason: ' ' },
      { ...ok, reason: 'x'.repeat(501) },
      { ...ok, scope: [] },
      { ...ok, scope: ['Project.Read'] },
      { ...ok, organizationId: 'nope' },
      { ...ok, extra: true },
    ]) {
      expect(createSupportRequestBody.safeParse(bad).success).toBe(false);
    }
    expect(approveSupportRequestBody.safeParse({}).success).toBe(true);
    expect(approveSupportRequestBody.safeParse({ hours: 2, scope: ['task.read'] }).success).toBe(
      true,
    );
    expect(approveSupportRequestBody.safeParse({ status: 'active' }).success).toBe(false);
  });
});

describe('support access use audit (fail closed)', () => {
  const config = { maxHours: 8, operatorRole: 'plan-platform-ops' };
  const grant = { supportGrant: { id: 'g1', expiresAt: '2027-01-01T00:00:00Z', scope: [] } };
  const req = (method: string) => {
    const listeners: Record<string, () => void> = {};
    return {
      method,
      originalUrl: '/api/v1/projects?q=secret',
      auth: { identity: { claims: { realm_access: { roles: ['plan-platform-ops'] } } } },
      res: {
        statusCode: 200,
        once: (event: string, cb: () => void) => (listeners[event] = cb),
      },
      listeners,
    };
  };
  const user = { id: 'u1' } as never;

  it('writes the start row before serving, then the final status', async () => {
    const calls: unknown[] = [];
    const service = {
      operatorOrganization: async () => grant,
      auditUse: async (e: unknown) => void calls.push(e),
    };
    const r = req('GET');
    const out = await new SupportAccessResolver(service as never, config).resolve(
      r as never,
      user,
      'o1',
    );
    expect(out).toBe(grant);
    expect(calls).toEqual([
      expect.objectContaining({ phase: 'start', grantId: 'g1', path: '/api/v1/projects' }),
    ]);
    r.listeners.finish?.();
    expect(calls[1]).toMatchObject({ phase: 'end', status: 200, outcome: 'success' });
  });

  it('refuses to serve when the start row cannot be written', async () => {
    const service = {
      operatorOrganization: async () => grant,
      auditUse: async () => {
        throw auditUnavailable();
      },
    };
    const r = req('GET');
    await expect(
      new SupportAccessResolver(service as never, config).resolve(r as never, user, 'o1'),
    ).rejects.toMatchObject({ status: 503 });
    expect(r.listeners.finish).toBeUndefined();
  });
});
