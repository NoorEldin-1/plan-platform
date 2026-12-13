import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { parseKeyring, openToken, sealToken, type TokenKeyring } from '@plan/social-connectors';

// ---------------------------------------------------------------------------------------------------------------
// Feature flag `automation` (FeatureFlagsService, task 4.6a). The executor asks it before every step and the webhook
// endpoint before accepting a delivery; the routes use @RequireFeature('automation').
// ---------------------------------------------------------------------------------------------------------------

export interface AutomationFeature {
  isEnabled(organizationId: string): Promise<boolean>;
}

export const AUTOMATION_FEATURE = Symbol('AUTOMATION_FEATURE');

// ---------------------------------------------------------------------------------------------------------------
// Secrets of incoming hooks and outbound destinations: sealed with AES-256-GCM (AUTOMATION_SECRET_KEYS, same
// keyring format and rotation rules as the social token keys). Outside production a fixed development key is used
// (with a warning); production without keys refuses to create or use secrets (503).
// ---------------------------------------------------------------------------------------------------------------

export interface AutomationSecrets {
  seal(plaintext: string, aad: string): string;
  open(blob: string, aad: string): string;
  /**
   * Platform-level HMAC key of the loop-prevention marker (`X-Plan-Chain`, see hmac.ts), derived from the same key
   * material. Never leaves the platform: only the platform can mint a marker that it later accepts.
   */
  readonly chainKey: string;
}

export const AUTOMATION_SECRETS = Symbol('AUTOMATION_SECRETS');

const DEV_KEY = createHash('sha256')
  .update('plan-development-automation-secret-key')
  .digest('base64');

export function loadAutomationSecrets(
  env: Record<string, string | undefined> = process.env,
): AutomationSecrets | null {
  const spec = env.AUTOMATION_SECRET_KEYS?.trim();
  let keyring: TokenKeyring;
  let material: string;
  if (spec) {
    keyring = parseKeyring(spec);
    material = spec;
  } else if (env.NODE_ENV === 'production') {
    new Logger('Automation').error(
      'AUTOMATION_SECRET_KEYS is not set: webhook hooks and outbound destinations are unavailable',
    );
    return null;
  } else {
    if (env.NODE_ENV !== 'test')
      new Logger('Automation').warn('AUTOMATION_SECRET_KEYS is not set: using the development key');
    keyring = parseKeyring(`dev:${DEV_KEY}`);
    material = `dev:${DEV_KEY}`;
  }
  return {
    seal: (plaintext, aad) => sealToken(keyring, plaintext, aad),
    open: (blob, aad) => openToken(keyring, blob, aad),
    chainKey: createHash('sha256').update('plan-automation-chain\0').update(material).digest('hex'),
  };
}
