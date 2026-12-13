import { createHash } from 'node:crypto';
import { CanActivate, type ExecutionContext, Inject, Injectable, Logger } from '@nestjs/common';
import { parseKeyring, openToken, sealToken, type TokenKeyring } from '@plan/social-connectors';
import type { AuthenticatedRequest } from '../../auth/auth.types.js';
import { featureDisabled } from './automation.errors.js';

// ---------------------------------------------------------------------------------------------------------------
// Feature flag. The contract is `FeatureFlagsService.isEnabled(orgId, 'automation')` (tenant settings, task 4.6a).
// Until that service is wired in, this gate answers with the contract default for `automation` (on). Swapping the
// provider is the only change needed: every route, the run executor and the webhook endpoint ask this gate.
// ---------------------------------------------------------------------------------------------------------------

export interface AutomationFeature {
  isEnabled(organizationId: string): Promise<boolean>;
}

export const AUTOMATION_FEATURE = Symbol('AUTOMATION_FEATURE');

export const defaultAutomationFeature: AutomationFeature = {
  isEnabled: () => Promise.resolve(true),
};

/** 404 FEATURE_DISABLED for every automation route of an organization that has the feature off. */
@Injectable()
export class AutomationFeatureGuard implements CanActivate {
  constructor(@Inject(AUTOMATION_FEATURE) private readonly feature: AutomationFeature) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const org = context.switchToHttp().getRequest<AuthenticatedRequest>().auth?.organization;
    if (!org) return true; // the global guards already refused an unauthenticated / org-less request
    if (!(await this.feature.isEnabled(org.organizationId))) throw featureDisabled();
    return true;
  }
}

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
