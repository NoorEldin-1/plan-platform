import { createHash } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { openToken, parseKeyring, resealIfStale, sealToken } from '@plan/social-connectors';

/**
 * Test-account secrets of the project profile are sealed with AES-256-GCM under `PROFILE_SECRET_KEYS` (same keyring
 * format and rotation rules as `SOCIAL_TOKEN_ENCRYPTION_KEYS`: `id:base64key,id:base64key`, the first key seals).
 * Production without the keys refuses to boot; a malformed keyring refuses to boot everywhere. Outside production a
 * fixed development key is used (with a warning), so a plain `pnpm dev` still starts.
 */
export interface ProfileSecrets {
  seal(plaintext: string, aad: string): string;
  open(blob: string, aad: string): string;
  /** A blob sealed with an older key, sealed again with the active one; null when it is already current. */
  resealIfStale(blob: string, aad: string): string | null;
  /** The key id new secrets are sealed with. */
  readonly activeKeyId: string;
}

export const PROFILE_SECRETS = Symbol.for('plan:profile-secrets');

const DEV_KEY = createHash('sha256').update('plan-development-profile-secret-key').digest('base64');

export function loadProfileSecrets(
  env: Record<string, string | undefined> = process.env,
): ProfileSecrets {
  const spec = env.PROFILE_SECRET_KEYS?.trim();
  if (!spec && env.NODE_ENV === 'production') {
    throw new Error(
      'PROFILE_SECRET_KEYS is required in production (keyring "id:base64-32-bytes", see docs/security.md)',
    );
  }
  if (!spec && env.NODE_ENV !== 'test') {
    new Logger('ProjectProfile').warn('PROFILE_SECRET_KEYS is not set: using the development key');
  }
  const keyring = parseKeyring(spec || `dev:${DEV_KEY}`);
  return {
    seal: (plaintext, aad) => sealToken(keyring, plaintext, aad),
    open: (blob, aad) => openToken(keyring, blob, aad),
    resealIfStale: (blob, aad) => resealIfStale(keyring, blob, aad),
    activeKeyId: keyring.activeKeyId,
  };
}

/** Binds a sealed secret to its organization and credential row: a ciphertext copied elsewhere does not open. */
export const credentialAad = (organizationId: string, credentialId: string): string =>
  `env-cred:${organizationId}:${credentialId}`;
