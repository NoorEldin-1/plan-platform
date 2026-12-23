import 'reflect-metadata';
import { Controller, Get } from '@nestjs/common';
import { withSystem, withTenant } from '@plan/database';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { expectForbidden, expectUnauthorized } from '@plan/testing';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit } from '../sprints/planning.test-support.js';
import { FeatureFlagsService } from './feature-flags.service.js';
import { RequireFeature } from './require-feature.js';
import type { FeatureFlagsDto, TenantSettingsDto } from './tenant-settings.service.js';

// Task 4.6a: tenant settings, feature flags and the feature guard against the real module stack and PostgreSQL.

/** Routes gated by flags, only for this test (the real gated routes arrive with their own tasks). */
@Controller('probe-feature')
class ProbeController {
  @Get('off-by-default')
  @SkipPermissionCheck()
  @RequireFeature('search.meilisearch')
  off(): { ok: true } {
    return { ok: true };
  }

  @Get('on-by-default')
  @SkipPermissionCheck()
  @RequireFeature('ai')
  on(): { ok: true } {
    return { ok: true };
  }
}

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'), { controllers: [ProbeController] });
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, audit } = k;
const A = (): string => h.fx.orgA.id;
const B = (): string => h.fx.orgB.id;

afterEach(async () => {
  // The cleanup below edits the table directly (no API call), so drop the in-process flag cache too.
  h.app.get(FeatureFlagsService).invalidate();
  for (const org of [h.fx.orgA, h.fx.orgB]) {
    await withSystem(
      async (tx) => {
        await tx.tenantFeatureFlag.deleteMany({});
        await tx.tenantSettings.deleteMany({});
      },
      { db: h.systemDb, context: { orgId: org.id } },
    );
  }
});

describe('authentication and permissions', () => {
  it.each([
    ['GET', 'settings'],
    ['PATCH', 'settings'],
    ['GET', 'settings/feature-flags'],
    ['PATCH', 'settings/feature-flags'],
    ['GET', 'probe-feature/off-by-default'],
  ])('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api
        .anonymous(A())
        .request(method, path, { body: method === 'PATCH' ? {} : undefined }),
    );
  });

  it('settings and flag changes need settings.manage (owner only by default)', async () => {
    for (const role of ['project_manager', 'employee', 'team_lead']) {
      const api = as(role);
      expectForbidden(await api.get('settings'));
      expectForbidden(await api.patch('settings', { allowGuestInvites: false }));
      expectForbidden(await api.patch('settings/feature-flags', { flags: { ai: false } }));
    }
    expect((await as('owner').get('settings')).status).toBe(200);
  });

  it('every member can read which features are on', async () => {
    const res = await as('employee').get<FeatureFlagsDto>('settings/feature-flags');
    expect(res.status, res.text).toBe(200);
    expect(res.body.enabled).toEqual(['automation', 'ai', 'procedures']);
    // Platform defaults and override state are for managers only.
    expect(res.body).toEqual({ enabled: ['automation', 'ai', 'procedures'] });
    const mgr = await as('owner').get<FeatureFlagsDto>('settings/feature-flags');
    expect(mgr.body.flags).toHaveLength(9);
  });
});

describe('tenant settings', () => {
  it('returns platform defaults before the first change', async () => {
    const res = await as('owner').get<TenantSettingsDto>('settings');
    expect(res.body).toEqual({
      supportEmail: null,
      notificationDigestHour: 8,
      allowGuestInvites: true,
      chatRetentionDays: null,
      version: 0,
      updatedAt: null,
    });
  });

  it('creates then updates settings with optimistic concurrency, and audits both', async () => {
    const owner = as('owner');
    const base = (await audit(A(), 'tenant_settings.update')).length;
    const first = await owner.patch<TenantSettingsDto>('settings', {
      supportEmail: 'help@example.com',
      notificationDigestHour: 17,
    });
    expect(first.status, first.text).toBe(200);
    expect(first.body).toMatchObject({
      supportEmail: 'help@example.com',
      notificationDigestHour: 17,
      allowGuestInvites: true,
      version: 1,
    });

    const second = await owner.patch<TenantSettingsDto>('settings', {
      expectedVersion: 1,
      allowGuestInvites: false,
      supportEmail: null,
    });
    expect(second.status, second.text).toBe(200);
    expect(second.body).toMatchObject({
      supportEmail: null,
      notificationDigestHour: 17,
      allowGuestInvites: false,
      version: 2,
    });

    await expectErr(
      await owner.patch('settings', { expectedVersion: 1, allowGuestInvites: true }),
      409,
      'STALE_VERSION',
    );
    expect((await owner.get<TenantSettingsDto>('settings')).body.version).toBe(2);

    const rows = (await audit(A(), 'tenant_settings.update')).slice(base);
    expect(rows).toHaveLength(2);
    expect(rows[1]?.summary).toMatchObject({
      changed: ['allowGuestInvites', 'supportEmail'],
      before: { notificationDigestHour: 17 },
      after: { allowGuestInvites: false, supportEmail: null },
    });
  });

  it('a first change with a stale expectedVersion is refused', async () => {
    await expectErr(
      await as('owner').patch('settings', { expectedVersion: 3, allowGuestInvites: false }),
      409,
      'STALE_VERSION',
    );
  });

  it.each([
    ['empty body', {}],
    ['bad email', { supportEmail: 'not-an-email' }],
    ['digest hour above 23', { notificationDigestHour: 24 }],
    ['negative digest hour', { notificationDigestHour: -1 }],
    ['fractional digest hour', { notificationDigestHour: 1.5 }],
    ['wrong type', { allowGuestInvites: 'yes' }],
    ['too short a chat retention', { chatRetentionDays: 7 }],
    ['unknown key', { allowGuestInvites: true, organizationId: 'x' }],
  ])('rejects %s with 422', async (_name, body) => {
    const before = (await audit(A(), 'tenant_settings.update')).length;
    await expectErr(await as('owner').patch('settings', body), 422, 'VALIDATION_FAILED');
    expect(await audit(A(), 'tenant_settings.update')).toHaveLength(before);
  });

  it('is isolated per organization', async () => {
    await as('owner').patch('settings', { notificationDigestHour: 3 });
    const other = await h.api.as(h.fx.orgB.users.owner, B()).get<TenantSettingsDto>('settings');
    expect(other.body.notificationDigestHour).toBe(8);
    expect(other.body.version).toBe(0);
    // Row level security: Organization B's context sees none of A's rows.
    const seenByB = await withTenant(
      B(),
      h.fx.orgB.users.owner.id,
      (tx) => tx.tenantSettings.findMany({}),
      { db: h.db },
    );
    expect(seenByB).toEqual([]);
  });
});

describe('feature flags', () => {
  it('lists every key with its default and override state', async () => {
    const res = await as('owner').get<FeatureFlagsDto>('settings/feature-flags');
    expect(res.status, res.text).toBe(200);
    expect(res.body.flags).toEqual([
      { key: 'automation', enabled: true, defaultEnabled: true, overridden: false },
      { key: 'ai', enabled: true, defaultEnabled: true, overridden: false },
      { key: 'ai.external_providers', enabled: false, defaultEnabled: false, overridden: false },
      { key: 'search.meilisearch', enabled: false, defaultEnabled: false, overridden: false },
      { key: 'studio.inbox', enabled: false, defaultEnabled: false, overridden: false },
      { key: 'procedures', enabled: true, defaultEnabled: true, overridden: false },
      { key: 'mcp.server', enabled: false, defaultEnabled: false, overridden: false },
      { key: 'ai.agent', enabled: false, defaultEnabled: false, overridden: false },
      { key: 'chat', enabled: false, defaultEnabled: false, overridden: false },
    ]);
  });

  it('sets and clears overrides, audits the effective change and records who did it', async () => {
    const owner = as('owner');
    const base = (await audit(A(), 'feature_flags.update')).length;
    const on = await owner.patch<FeatureFlagsDto>('settings/feature-flags', {
      flags: { 'search.meilisearch': true, ai: false },
    });
    expect(on.status, on.text).toBe(200);
    expect(on.body.enabled).toEqual(['automation', 'search.meilisearch', 'procedures']);
    expect(on.body.flags?.find((f) => f.key === 'ai')).toMatchObject({
      enabled: false,
      defaultEnabled: true,
      overridden: true,
    });

    const rows = await withSystem((tx) => tx.tenantFeatureFlag.findMany({}), {
      db: h.systemDb,
      context: { orgId: A() },
    });
    expect(rows.map((r) => r.key).sort()).toEqual(['ai', 'search.meilisearch']);
    expect(rows.every((r) => r.updatedByUserId === h.fx.orgA.users.owner.id)).toBe(true);

    const off = await owner.patch<FeatureFlagsDto>('settings/feature-flags', {
      flags: { ai: null, 'search.meilisearch': null },
    });
    expect(off.body.enabled).toEqual(['automation', 'ai', 'procedures']);
    expect(off.body.flags?.every((f) => !f.overridden)).toBe(true);

    const log = (await audit(A(), 'feature_flags.update')).slice(base);
    expect(log).toHaveLength(2);
    expect(log[0]?.summary).toMatchObject({
      effectiveChanges: {
        ai: { from: true, to: false },
        'search.meilisearch': { from: false, to: true },
      },
    });
  });

  it.each([
    ['unknown key', { flags: { nope: true } }],
    ['non boolean value', { flags: { ai: 'on' } }],
    ['empty flags', { flags: {} }],
    ['missing flags', {}],
    ['extra key', { flags: { ai: true }, other: 1 }],
  ])('rejects %s with 422 and changes nothing', async (_name, body) => {
    const before = (await audit(A(), 'feature_flags.update')).length;
    await expectErr(
      await as('owner').patch('settings/feature-flags', body),
      422,
      'VALIDATION_FAILED',
    );
    expect(await audit(A(), 'feature_flags.update')).toHaveLength(before);
  });

  it('keeps one organization overrides away from another', async () => {
    await as('owner').patch('settings/feature-flags', { flags: { 'ai.external_providers': true } });
    const b = await h.api
      .as(h.fx.orgB.users.owner, B())
      .get<FeatureFlagsDto>('settings/feature-flags');
    expect(b.body.enabled).toEqual(['automation', 'ai', 'procedures']);
    const seenByB = await withTenant(
      B(),
      h.fx.orgB.users.owner.id,
      (tx) => tx.tenantFeatureFlag.findMany({}),
      { db: h.db },
    );
    expect(seenByB).toEqual([]);
    expect(await audit(B(), 'feature_flags.update')).toHaveLength(0);
  });
});

describe('@RequireFeature guard', () => {
  it('returns 404 FEATURE_DISABLED while the flag is off and 200 once the tenant turns it on', async () => {
    const emp = as('employee');
    const off = await emp.get('probe-feature/off-by-default');
    const e = await expectErr(off, 404, 'FEATURE_DISABLED');
    expect(e.details).toEqual({ feature: 'search.meilisearch' });

    await as('owner').patch('settings/feature-flags', { flags: { 'search.meilisearch': true } });
    const on = await emp.get('probe-feature/off-by-default');
    expect(on.status, on.text).toBe(200);

    // Organization B never turned it on.
    await expectErr(
      await h.api.as(h.fx.orgB.users.employee, B()).get('probe-feature/off-by-default'),
      404,
      'FEATURE_DISABLED',
    );
  });

  it('a default-on feature can be switched off for one tenant only', async () => {
    expect((await as('employee').get('probe-feature/on-by-default')).status).toBe(200);
    await as('owner').patch('settings/feature-flags', { flags: { ai: false } });
    await expectErr(
      await as('employee').get('probe-feature/on-by-default'),
      404,
      'FEATURE_DISABLED',
    );
    expect(
      (await h.api.as(h.fx.orgB.users.employee, B()).get('probe-feature/on-by-default')).status,
    ).toBe(200);
    await as('owner').patch('settings/feature-flags', { flags: { ai: null } });
    expect((await as('employee').get('probe-feature/on-by-default')).status).toBe(200);
  });
});
