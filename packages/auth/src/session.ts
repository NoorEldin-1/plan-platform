import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { EncryptJWT, jwtDecrypt } from 'jose';

/** Minimum secret length. `openssl rand -base64 48` gives 64 characters. */
const MIN_SECRET_LENGTH = 32;
const SALT = Buffer.from('plan-auth-v1');

function assertSecret(secret: unknown): asserts secret is string {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`SESSION_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
  }
}

function deriveKey(secret: string, info: string): Uint8Array {
  return new Uint8Array(hkdfSync('sha256', secret, SALT, info, 32));
}

export interface SessionCodecOptions {
  secret: string;
  /**
   * Domain separation: a value sealed for one purpose can never be opened as another
   * (for example the short-lived login-flow cookie cannot stand in for a session).
   */
  purpose: string;
}

export interface SessionCodec {
  /** Encrypts and authenticates `payload` (JWE, dir + A256GCM) with an absolute expiry. */
  seal(payload: object, options: { maxAgeSeconds: number }): Promise<string>;
  /** Returns the payload, or `null` for anything that is not a valid, unexpired value sealed for this purpose. */
  unseal<T extends object = Record<string, unknown>>(sealed: unknown): Promise<T | null>;
}

/**
 * Stateless, encrypted session values (cookies). Confidentiality + integrity come
 * from AES-256-GCM; the key is derived from the secret with HKDF per purpose.
 */
export function createSessionCodec(options: SessionCodecOptions): SessionCodec {
  assertSecret(options.secret);
  if (!options.purpose) throw new Error('createSessionCodec: purpose is required');
  const key = deriveKey(options.secret, `session:${options.purpose}`);
  const typ = `plan+${options.purpose}`;

  return {
    async seal(payload, { maxAgeSeconds }) {
      const now = Math.floor(Date.now() / 1000);
      return new EncryptJWT({ d: payload })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ })
        .setIssuedAt(now)
        .setExpirationTime(now + maxAgeSeconds)
        .encrypt(key);
    },
    async unseal<T extends object>(sealed: unknown): Promise<T | null> {
      if (typeof sealed !== 'string' || sealed.length === 0 || sealed.length > 64 * 1024)
        return null;
      try {
        const { payload, protectedHeader } = await jwtDecrypt(sealed, key, {
          keyManagementAlgorithms: ['dir'],
          contentEncryptionAlgorithms: ['A256GCM'],
        });
        if (protectedHeader.typ !== typ) return null;
        const data = payload.d;
        return typeof data === 'object' && data !== null ? (data as T) : null;
      } catch {
        return null;
      }
    },
  };
}

/**
 * CSRF token for the synchronizer/double-submit pattern: an HMAC of the session id,
 * so a token is only valid for the session that rendered it and cannot be forged
 * without the server secret.
 */
export function createCsrfToken(secret: string, sessionId: string): string {
  assertSecret(secret);
  if (typeof sessionId !== 'string' || sessionId.length === 0)
    throw new Error('sessionId is required');
  return createHmac('sha256', deriveKey(secret, 'csrf')).update(sessionId).digest('base64url');
}

export function verifyCsrfToken(secret: string, sessionId: string, token: unknown): boolean {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return false;
  if (typeof token !== 'string' || token.length === 0 || token.length > 128) return false;
  const expected = Buffer.from(createCsrfToken(secret, sessionId));
  const given = Buffer.from(token);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
