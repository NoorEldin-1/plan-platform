import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const b64u = (b: Buffer): string => b.toString('base64url');

/** RFC 7636: 43..128 chars of unreserved characters; we use 32 random bytes (43 chars). */
export function createCodeVerifier(): string {
  return b64u(randomBytes(32));
}

export function codeChallengeS256(verifier: string): string {
  return b64u(createHash('sha256').update(verifier).digest());
}

/** Unguessable, single-use authorization `state` (256 bits). */
export function createState(): string {
  return b64u(randomBytes(32));
}

/** Only the hash of `state` is stored, so a database leak cannot be replayed into a callback. */
export function hashState(state: string): string {
  return createHash('sha256').update(state).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
