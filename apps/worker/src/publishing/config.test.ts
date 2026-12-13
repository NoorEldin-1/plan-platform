import { describe, expect, it } from 'vitest';
import { loadPublishingConfig } from './config.js';
import { principalFrom, mayStillPublish, type MemberGrantRow } from './permissions.js';

const KEYS = `k1:${Buffer.alloc(32, 7).toString('base64')}`;
const ORG = '11111111-1111-4111-8111-111111111111';
const MEM = '22222222-2222-4222-8222-222222222222';

describe('loadPublishingConfig', () => {
  it('is off without keys outside production, and required in production', () => {
    expect(loadPublishingConfig({ NODE_ENV: 'development' })).toBeNull();
    expect(() => loadPublishingConfig({ NODE_ENV: 'production' })).toThrow(
      /required in production/,
    );
  });

  it('rejects malformed keys and refuses the mock provider in production', () => {
    expect(() => loadPublishingConfig({ SOCIAL_TOKEN_ENCRYPTION_KEYS: 'k1:short' })).toThrow(
      /SOCIAL_TOKEN_ENCRYPTION_KEYS/,
    );
    expect(() =>
      loadPublishingConfig({
        NODE_ENV: 'production',
        SOCIAL_TOKEN_ENCRYPTION_KEYS: KEYS,
        SOCIAL_MOCK_PROVIDER_URL: 'http://mock',
      }),
    ).toThrow(/must not be set in production/);
  });

  it('wires the mock adapter outside production and applies the defaults', () => {
    const c = loadPublishingConfig({
      NODE_ENV: 'test',
      SOCIAL_TOKEN_ENCRYPTION_KEYS: KEYS,
      SOCIAL_MOCK_PROVIDER_URL: 'http://mock',
    });
    expect(c?.adapters.has('mock')).toBe(true);
    expect(c).toMatchObject({ intervalMs: 5000, batchSize: 50, stuckAfterSeconds: 330 });
  });

  it('the stuck threshold can never undercut the attempt lease (5 min + margin)', () => {
    expect(() =>
      loadPublishingConfig({
        SOCIAL_TOKEN_ENCRYPTION_KEYS: KEYS,
        PUBLISHING_STUCK_AFTER_SECONDS: '60',
      }),
    ).toThrow(/PUBLISHING_STUCK_AFTER_SECONDS must be an integer between 330/);
    expect(() =>
      loadPublishingConfig({ SOCIAL_TOKEN_ENCRYPTION_KEYS: KEYS, PUBLISHING_BATCH_SIZE: '0' }),
    ).toThrow(/PUBLISHING_BATCH_SIZE/);
    expect(() =>
      loadPublishingConfig({
        SOCIAL_TOKEN_ENCRYPTION_KEYS: KEYS,
        SOCIAL_MOCK_PROVIDER_URL: 'http://mock',
        SOCIAL_MOCK_PROVIDER_TIMEOUT_MS: '60000',
      }),
    ).toThrow(/SOCIAL_MOCK_PROVIDER_TIMEOUT_MS/);
  });
});

const row = (over: Partial<MemberGrantRow>): MemberGrantRow => ({
  user_id: '33333333-3333-4333-8333-333333333333',
  grant_id: '44444444-4444-4444-8444-444444444444',
  scope_type: 'organization',
  scope_id: null,
  role_key: 'publisher',
  role_name: 'Publisher',
  is_system: true,
  permission_keys: [],
  ...over,
});

describe('the permission recheck of the member who scheduled', () => {
  it('a system publisher (catalog role) may publish; no rows (inactive membership) may not', () => {
    expect(mayStillPublish(ORG, MEM, [row({})])).toBe(true);
    expect(mayStillPublish(ORG, MEM, [])).toBe(false);
    expect(principalFrom(ORG, MEM, [])).toBeNull();
  });

  it('roles without social.schedule are refused; a custom role is its stored permissions', () => {
    expect(mayStillPublish(ORG, MEM, [row({ role_key: 'employee', role_name: 'Employee' })])).toBe(
      false,
    );
    expect(
      mayStillPublish(ORG, MEM, [
        row({ role_key: 'scheduler', is_system: false, permission_keys: ['social.schedule'] }),
      ]),
    ).toBe(true);
    // a custom role named like a system role does not inherit the catalog
    expect(
      mayStillPublish(ORG, MEM, [
        row({ role_key: 'publisher', is_system: false, permission_keys: [] }),
      ]),
    ).toBe(false);
  });

  it('a grant scoped below the organization does not allow the organization-level action', () => {
    expect(
      mayStillPublish(ORG, MEM, [
        row({ scope_type: 'department', scope_id: '55555555-5555-4555-8555-555555555555' }),
      ]),
    ).toBe(false);
  });
});
