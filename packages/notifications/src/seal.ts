import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

/**
 * Authenticated encryption (AES-256-GCM) for short secrets that must travel through the transactional
 * outbox, for example an invitation token: the database only ever stores the token's hash, so the
 * outbox payload must not hold the raw token in clear text.
 *
 * Format: `v1.<iv>.<tag>.<ciphertext>` (base64url). `aad` binds the sealed value to its owner (the
 * invitation id), so a sealed token cannot be replayed onto another invitation's event.
 */
const VERSION = 'v1';
const IV_BYTES = 12;

export class SealError extends Error {
  override readonly name = 'SealError';
}

/** Derives a 32-byte key for one purpose from a configured secret (HKDF-SHA256). */
export function deriveSealKey(secret: string, purpose: string): Buffer {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new SealError('The sealing secret must be at least 16 characters long');
  }
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), `plan:seal:${purpose}`, 32));
}

export function seal(key: Buffer, plaintext: string, aad: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
}

export function open(key: Buffer, sealed: string, aad: string): string {
  const parts = typeof sealed === 'string' ? sealed.split('.') : [];
  if (parts.length !== 4 || parts[0] !== VERSION) throw new SealError('Malformed sealed value');
  try {
    const iv = Buffer.from(parts[1]!, 'base64url');
    const tag = Buffer.from(parts[2]!, 'base64url');
    const ciphertext = Buffer.from(parts[3]!, 'base64url');
    if (iv.length !== IV_BYTES) throw new Error('bad iv');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    // Never say why: wrong key, tampering and wrong owner look the same.
    throw new SealError('The sealed value could not be opened');
  }
}
