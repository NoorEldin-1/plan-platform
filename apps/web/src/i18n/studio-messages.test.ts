import { describe, expect, it } from 'vitest';
import ar from '../../messages/ar.json';
import en from '../../messages/en.json';

const keys = (o: unknown, prefix = ''): string[] =>
  o && typeof o === 'object'
    ? Object.entries(o).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k))
    : [prefix];

describe('Studio messages', () => {
  it('studioHub and studioAdmin have the same keys in English and Arabic', () => {
    for (const ns of ['studioHub', 'studioAdmin'] as const) {
      const e = new Set(keys((en as Record<string, unknown>)[ns]));
      const a = new Set(keys((ar as Record<string, unknown>)[ns]));
      expect([...e].filter((k) => !a.has(k))).toEqual([]);
      expect([...a].filter((k) => !e.has(k))).toEqual([]);
    }
  });

  it('every stable social error code has a message in both languages', () => {
    const codes = [
      'SOCIAL_UNAVAILABLE',
      'SOCIAL_PROVIDER_NOT_AVAILABLE',
      'SOCIAL_INVALID_OAUTH_STATE',
      'SOCIAL_OAUTH_DENIED',
      'SOCIAL_OAUTH_EXCHANGE_FAILED',
      'SOCIAL_ACCOUNT_TYPE_UNSUPPORTED',
      'SOCIAL_ACCOUNT_MISMATCH',
      'SOCIAL_TOO_MANY_PENDING',
      'SOCIAL_ACCOUNT_NOT_CONNECTED',
      'SOCIAL_CAPABILITY_NOT_VERIFIED',
      'ACCOUNT_ALREADY_ASSIGNED',
      'FORBIDDEN',
      'NOT_FOUND',
      'STALE_VERSION',
      'VALIDATION_FAILED',
    ];
    for (const m of [en, ar]) {
      const errors = (m as unknown as { studioHub: { errors: Record<string, string> } }).studioHub
        .errors;
      for (const c of codes) expect(errors[c], c).toBeTruthy();
    }
  });
});
