import { describe, expect, it } from 'vitest';
import { buildIntegrationStatus, bareHost, isLocalHost, ownerOf } from './integrations.status.js';

const byId = (env: Record<string, string>, flags: string[] = ['automation', 'ai']) =>
  Object.fromEntries(buildIntegrationStatus(env, flags).items.map((i) => [i.id, i]));

describe('integration readiness', () => {
  it('an empty environment is not configured everywhere except the built-in webhooks', () => {
    const s = byId({});
    expect(Object.values(s).map((i) => `${i.id}:${i.state}`)).toEqual([
      'email:not_configured',
      'social:not_configured',
      'ai_gateway:not_configured',
      'search:not_configured',
      'webhooks:active',
      'storage:not_configured',
      'monitoring:not_configured',
      'backup:not_configured',
    ]);
  });

  it('local doubles are test mode and real hosts are configured', () => {
    expect(byId({ SMTP_HOST: 'mailpit' }).email?.state).toBe('test_mode');
    expect(byId({ SMTP_HOST: 'smtp.example.com' }).email?.state).toBe('configured');
    expect(byId({ AI_MOCK_INPROCESS: 'true' }).ai_gateway?.state).toBe('test_mode');
    expect(byId({ AI_OPENAI_API_KEY: 'k' }).ai_gateway?.state).toBe('configured');
    expect(byId({ BACKUP_DESTINATION: './backups' }).backup?.state).toBe('test_mode');
    expect(byId({ BACKUP_DESTINATION: 's3://bucket/x' }).backup?.state).toBe('configured');
    expect(byId({ MEILISEARCH_URL: 'http://localhost:7700' }).search?.state).toBe('test_mode');
  });

  it('social needs token keys; the mock provider is test mode, real client pairs are configured', () => {
    expect(byId({ SOCIAL_MOCK_PROVIDER_URL: 'http://m' }).social?.state).toBe('not_configured');
    const keys = { SOCIAL_TOKEN_ENCRYPTION_KEYS: 'x' };
    expect(byId({ ...keys, SOCIAL_MOCK_PROVIDER_URL: 'http://m' }).social?.state).toBe('test_mode');
    expect(
      byId({ ...keys, SOCIAL_X_CLIENT_ID: 'a', SOCIAL_X_CLIENT_SECRET: 'b' }).social?.details,
    ).toMatchObject({ realProviders: 1, providers: 'x' });
  });

  it('webhooks follow the automation flag', () => {
    expect(byId({}, []).webhooks?.state).toBe('not_configured');
  });

  it('never copies a secret, a URL, a path or credentials into the answer', () => {
    const secrets = [
      'smtp-pass-123',
      'ai-key-abc',
      's3-secret-zzz',
      'meili-key-qqq',
      'metrics-tok-777',
      'hooks.example.com/services/T0/B0/xyz',
      'user:pw@meili.example.com',
      '/mnt/private-backup-dir',
      'social-client-secret-9',
      'social-keys-material',
    ];
    const out = JSON.stringify(
      buildIntegrationStatus(
        {
          SMTP_HOST: 'user:smtp-pass-123@smtp.example.com',
          SMTP_USER: 'u',
          SMTP_PASSWORD: 'smtp-pass-123',
          AI_OPENAI_API_KEY: 'ai-key-abc',
          S3_ENDPOINT: 'https://s3.example.com/path',
          S3_BUCKET: 'b',
          S3_ACCESS_KEY: 'AKIA',
          S3_SECRET_KEY: 's3-secret-zzz',
          MEILISEARCH_URL: 'https://user:pw@meili.example.com',
          MEILISEARCH_API_KEY: 'meili-key-qqq',
          METRICS_TOKEN: 'metrics-tok-777',
          ALERT_ROUTE_WEBHOOK_URL: 'https://hooks.example.com/services/T0/B0/xyz',
          BACKUP_DESTINATION: '/mnt/private-backup-dir',
          SOCIAL_TOKEN_ENCRYPTION_KEYS: 'social-keys-material',
          SOCIAL_X_CLIENT_ID: 'id',
          SOCIAL_X_CLIENT_SECRET: 'social-client-secret-9',
        },
        ['automation'],
      ),
    );
    for (const s of secrets) expect(out).not.toContain(s);
    expect(out).not.toContain('pw@');
  });

  it('owner comes from INTEGRATION_OWNER_<ID> and ignores control characters or long values', () => {
    expect(ownerOf({ INTEGRATION_OWNER_EMAIL: ' Sara ' }, 'email')).toBe('Sara');
    expect(ownerOf({ INTEGRATION_OWNER_EMAIL: 'a\nb' }, 'email')).toBeNull();
    expect(ownerOf({ INTEGRATION_OWNER_EMAIL: 'x'.repeat(81) }, 'email')).toBeNull();
    expect(ownerOf({}, 'email')).toBeNull();
  });

  it('returns no host names, only whether TLS is on', () => {
    const out = JSON.stringify(
      buildIntegrationStatus(
        {
          SMTP_HOST: 'mailpit',
          MEILISEARCH_URL: 'https://meili.corp.internal',
          S3_ENDPOINT: 'http://seaweedfs:8333',
          S3_BUCKET: 'b',
          S3_ACCESS_KEY: 'a',
          S3_SECRET_KEY: 's',
        },
        [],
      ),
    );
    for (const h of ['mailpit', 'meili.corp.internal', 'seaweedfs']) expect(out).not.toContain(h);
    expect(byId({ MEILISEARCH_URL: 'https://m.example.com' }).search?.details.tls).toBe(true);
  });

  it('host helpers', () => {
    expect(bareHost('https://u:p@Host.Example.com:8080/x')).toBe('host.example.com');
    expect(bareHost('')).toBeNull();
    expect(isLocalHost('seaweedfs')).toBe(true);
    expect(isLocalHost('s3.example.com')).toBe(false);
  });
});
