import { Logger } from '@nestjs/common';
import {
  loadRealAdapters,
  MockProviderAdapter,
  parseKeyring,
  type ProviderAdapter,
  type ProviderId,
  type TokenKeyring,
} from '@plan/social-connectors';

import { MAX_PROVIDER_TIMEOUT_MS } from './social-accounts.tokens.js';

export const SOCIAL_RUNTIME = Symbol.for('plan:social-runtime');

/** A provider HTTP timeout must be a positive integer and end well inside the account lock lease. */
export function parseProviderTimeout(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > MAX_PROVIDER_TIMEOUT_MS) {
    throw new Error(
      `SOCIAL_MOCK_PROVIDER_TIMEOUT_MS must be an integer from 1 to ${MAX_PROVIDER_TIMEOUT_MS}`,
    );
  }
  return n;
}

export interface SocialRuntime {
  keyring: TokenKeyring;
  redirectUri: string;
  /** Adapters that are configured in this deployment. Real providers arrive with the adapters task. */
  adapters: ReadonlyMap<ProviderId, ProviderAdapter>;
  /** OAuth transactions live this long. */
  oauthTtlMs: number;
  /** A manual connection check on one account is refused (429) for this long after the previous one. */
  checkCooldownMs: number;
}

/** SOCIAL_CHECK_COOLDOWN_MS: a non-negative integer number of milliseconds (default 5000, 0 turns the limit off). */
export function parseCheckCooldown(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 5000;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 3_600_000) {
    throw new Error('SOCIAL_CHECK_COOLDOWN_MS must be an integer from 0 to 3600000');
  }
  return n;
}

/**
 * Production fails fast when the token keys are missing, and refuses the mock provider outright (a dev/test
 * surface, never reachable in production). Elsewhere, missing keys leave social accounts OFF (the endpoints answer
 * 503 SOCIAL_UNAVAILABLE) so a plain `pnpm dev` still boots.
 */
export function loadSocialRuntime(
  env: Record<string, string | undefined> = process.env,
): SocialRuntime | null {
  const production = env.NODE_ENV === 'production';
  const keys = env.SOCIAL_TOKEN_ENCRYPTION_KEYS?.trim();
  const mockUrl = env.SOCIAL_MOCK_PROVIDER_URL?.trim();
  if (production && mockUrl) {
    throw new Error('SOCIAL_MOCK_PROVIDER_URL must not be set in production');
  }
  if (!keys) {
    if (production) throw new Error('SOCIAL_TOKEN_ENCRYPTION_KEYS is required in production');
    if (env.NODE_ENV !== 'test') {
      new Logger('SocialAccounts').warn(
        'SOCIAL_TOKEN_ENCRYPTION_KEYS is not set: social accounts are disabled',
      );
    }
    return null;
  }
  const keyring = parseKeyring(keys);
  const appUrl = (env.APP_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
  const redirectUri = env.SOCIAL_OAUTH_REDIRECT_URI?.trim() || `${appUrl}/studio/accounts/callback`;
  // Real providers are present only when BOTH client id and secret are configured; a half-configured one throws.
  const adapters = loadRealAdapters(env);
  if (mockUrl) {
    adapters.set(
      'mock',
      new MockProviderAdapter({
        baseUrl: mockUrl,
        ...(env.SOCIAL_MOCK_PROVIDER_TIMEOUT_MS
          ? { timeoutMs: parseProviderTimeout(env.SOCIAL_MOCK_PROVIDER_TIMEOUT_MS) }
          : {}),
      }),
    );
  }
  return {
    keyring,
    redirectUri,
    adapters,
    oauthTtlMs: 10 * 60_000,
    checkCooldownMs: parseCheckCooldown(env.SOCIAL_CHECK_COOLDOWN_MS),
  };
}
