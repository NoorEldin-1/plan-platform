import 'reflect-metadata';
import { withSystem } from '@plan/database';
import { expectForbidden, expectUnauthorized } from '@plan/testing';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit } from '../sprints/planning.test-support.js';
import { FeatureFlagsService } from './feature-flags.service.js';
import type { IntegrationsDto } from './integrations.status.js';

// Task 4.6b: the read-only integration readiness endpoint against the real module stack and PostgreSQL.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const { as } = makeKit(() => h);

const SECRET_ENV = {
  SMTP_HOST: 'smtp.integration-test.example',
  SMTP_PASSWORD: 'SECRET-smtp-password-4711',
  AI_OPENAI_API_KEY: 'SECRET-openai-key-4711',
  S3_SECRET_KEY: 'SECRET-s3-key-4711',
  METRICS_TOKEN: 'SECRET-metrics-token-4711',
  ALERT_ROUTE_WEBHOOK_URL: 'https://alerts.example/hook/SECRET-route-4711',
  MEILISEARCH_URL: 'https://user:SECRET-meili-userinfo-4711@meili.internal-dns.example',
  MEILISEARCH_API_KEY: 'SECRET-meili-key-4711',
  S3_ENDPOINT: 'https://s3.internal-dns.example',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY: 'SECRET-s3-access-4711',
  BACKUP_DESTINATION: '/mnt/SECRET-backup-path-4711',
  SOCIAL_TOKEN_ENCRYPTION_KEYS: 'SECRET-social-keys-4711',
  SOCIAL_X_CLIENT_ID: 'SECRET-x-id-4711',
  SOCIAL_X_CLIENT_SECRET: 'SECRET-x-secret-4711',
  INTEGRATION_OWNER_EMAIL: 'Dana Operations',
};
const saved: Record<string, string | undefined> = {};
function setEnv(env: Record<string, string>): void {
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
}
afterEach(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  h.app.get(FeatureFlagsService).invalidate();
  for (const org of [h.fx.orgA, h.fx.orgB]) {
    await withSystem((tx) => tx.tenantFeatureFlag.deleteMany({}), {
      db: h.systemDb,
      context: { orgId: org.id },
    });
  }
});

describe('GET /settings/integrations', () => {
  it('without a token is 401', async () => {
    expectUnauthorized(await h.api.anonymous(h.fx.orgA.id).get('settings/integrations'));
  });

  it('needs integration.manage (owner by default): everyone else is 403', async () => {
    for (const role of ['project_manager', 'employee', 'team_lead']) {
      expectForbidden(await as(role).get('settings/integrations'));
    }
    const ok = await as('owner').get<IntegrationsDto>('settings/integrations');
    expect(ok.status, ok.text).toBe(200);
    expect(ok.headers.get('cache-control') ?? '').toContain('no-store');
    expect(ok.body.items.map((i) => i.id)).toEqual([
      'email',
      'social',
      'ai_gateway',
      'search',
      'webhooks',
      'storage',
      'monitoring',
      'backup',
    ]);
  });

  it('reports state and the named owner but never a secret value', async () => {
    setEnv(SECRET_ENV);
    const res = await as('owner').get<IntegrationsDto>('settings/integrations');
    expect(res.status, res.text).toBe(200);
    const byId = Object.fromEntries(res.body.items.map((i) => [i.id, i]));
    expect(byId.email).toMatchObject({ state: 'configured', owner: 'Dana Operations' });
    expect(byId.ai_gateway?.state).toBe('configured');
    expect(byId.monitoring?.state).toBe('configured');
    for (const v of Object.values(SECRET_ENV).filter((x) => x.includes('SECRET'))) {
      expect(res.text).not.toContain(v);
    }
    expect(res.text).not.toContain('SECRET');
    // Host names are platform topology: never returned.
    for (const h of ['smtp.integration-test.example', 'internal-dns.example'])
      expect(res.text).not.toContain(h);
  });

  it('webhooks follow this organization feature flag', async () => {
    const on = await as('owner').get<IntegrationsDto>('settings/integrations');
    expect(on.body.items.find((i) => i.id === 'webhooks')?.state).toBe('active');
    const off = await as('owner').patch('settings/feature-flags', { flags: { automation: false } });
    expect(off.status, off.text).toBe(200);
    const res = await as('owner').get<IntegrationsDto>('settings/integrations');
    expect(res.body.items.find((i) => i.id === 'webhooks')?.state).toBe('not_configured');
    // Organization B is unaffected by A's override, and A's owner cannot read through B's organization header.
    const other = await h.api
      .as(h.fx.orgB.users.owner, h.fx.orgB.id)
      .get<IntegrationsDto>('settings/integrations');
    expect(other.body.items.find((i) => i.id === 'webhooks')?.state).toBe('active');
    const crossed = await h.api
      .as(h.fx.orgA.users.owner, h.fx.orgB.id)
      .get('settings/integrations');
    expect(crossed.status).toBeGreaterThanOrEqual(403);
    expect(crossed.status).toBeLessThan(500);
  });
});
