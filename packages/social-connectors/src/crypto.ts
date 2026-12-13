import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Token encryption at rest: AES-256-GCM, random 96-bit IV, the key id embedded in the blob so keys can rotate
 * (new writes use the first key; old blobs stay readable while their key is still configured). `aad` binds a
 * blob to its owner (organization, account, purpose), so a ciphertext copied to another row will not open.
 *
 * Blob format: `v1.<keyId>.<iv b64url>.<tag b64url>.<ciphertext b64url>`.
 */
export interface TokenKeyring {
  readonly activeKeyId: string;
  keyFor(id: string): Buffer | undefined;
}

export class TokenCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenCryptoError';
  }
}

const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;

/** `SOCIAL_TOKEN_ENCRYPTION_KEYS="2026a:<base64 32 bytes>,2025b:<base64 32 bytes>"`; the first entry is active. */
export function parseKeyring(spec: string): TokenKeyring {
  const keys = new Map<string, Buffer>();
  let active: string | undefined;
  for (const part of spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const at = part.indexOf(':');
    const id = at < 0 ? '' : part.slice(0, at);
    const key = Buffer.from(at < 0 ? '' : part.slice(at + 1), 'base64');
    if (!KEY_ID.test(id)) throw new TokenCryptoError('Token key id is malformed');
    if (key.length !== 32) throw new TokenCryptoError(`Token key ${id} must be 32 bytes (base64)`);
    if (keys.has(id)) throw new TokenCryptoError(`Token key ${id} is listed twice`);
    keys.set(id, key);
    active ??= id;
  }
  if (!active) throw new TokenCryptoError('No token encryption key configured');
  return { activeKeyId: active, keyFor: (id) => keys.get(id) };
}

export function sealToken(keyring: TokenKeyring, plaintext: string, aad: string): string {
  const key = keyring.keyFor(keyring.activeKeyId);
  if (!key) throw new TokenCryptoError('Active token key missing');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const b = (x: Buffer): string => x.toString('base64url');
  return ['v1', keyring.activeKeyId, b(iv), b(cipher.getAuthTag()), b(ct)].join('.');
}

export function openToken(keyring: TokenKeyring, blob: string, aad: string): string {
  const [v, keyId, iv, tag, ct, extra] = blob.split('.');
  if (v !== 'v1' || !keyId || !iv || !tag || ct === undefined || extra !== undefined) {
    throw new TokenCryptoError('Malformed token blob');
  }
  const key = keyring.keyFor(keyId);
  if (!key) throw new TokenCryptoError(`Token key ${keyId} is not configured`);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ct, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    // Deliberately uninformative: never say whether the key, the AAD or the data was wrong.
    throw new TokenCryptoError('Token blob could not be decrypted');
  }
}

/** Key id a blob was sealed with (to find rows that still need re-encryption after a rotation). */
export function blobKeyId(blob: string): string | undefined {
  const [v, id] = blob.split('.');
  return v === 'v1' ? id : undefined;
}

/** Hides secrets from logs, alerts and error messages. */
export function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 6) out = out.split(s).join('[redacted]');
  return out;
}

/**
 * Key rotation (task 4.8a): re-seals `blob` under the active key when it was sealed with an older one, else returns
 * `null` (nothing to do). The plaintext never leaves this function. Procedure: docs/security.md, "Token encryption
 * key rotation" (add the new key FIRST, re-seal, then drop the old key once no blob references it).
 */
export function resealIfStale(keyring: TokenKeyring, blob: string, aad: string): string | null {
  if (blobKeyId(blob) === keyring.activeKeyId) return null;
  return sealToken(keyring, openToken(keyring, blob, aad), aad);
}
