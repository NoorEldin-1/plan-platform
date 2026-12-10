import { createHash, randomBytes } from 'node:crypto';

/** 32 random bytes = 256 bits of entropy, URL-safe (43 characters). */
export const TOKEN_BYTES = 32;

/** Shape check only (bounds the work done for hostile input); it says nothing about validity. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{16,256}$/;

export interface GeneratedToken {
  /** Goes into the e-mail link and nowhere else. Never stored, never logged. */
  token: string;
  /** SHA-256 (hex) of `token`: the only form that is stored. */
  tokenHash: string;
}

export function generateInviteToken(): GeneratedToken {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  return { token, tokenHash: hashInviteToken(token) };
}

export function hashInviteToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function isPlausibleToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_SHAPE.test(value);
}

export const MIN_TTL_DAYS = 1;
export const MAX_TTL_DAYS = 30;
export const DEFAULT_TTL_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Expiry instant for an invitation issued at `now`. */
export function computeExpiry(now: Date, ttlDays: number): Date {
  if (!Number.isFinite(ttlDays) || ttlDays < MIN_TTL_DAYS || ttlDays > MAX_TTL_DAYS) {
    throw new RangeError(
      `Invitation lifetime must be between ${MIN_TTL_DAYS} and ${MAX_TTL_DAYS} days`,
    );
  }
  return new Date(now.getTime() + ttlDays * DAY_MS);
}

/** An invitation is expired from its `expires_at` instant onward. */
export function isExpired(expiresAt: Date, now: Date): boolean {
  return expiresAt.getTime() <= now.getTime();
}

export type InvitationStatus = 'pending' | 'accepted' | 'revoked' | 'expired';

export function invitationStatus(
  row: { acceptedAt: Date | null; revokedAt: Date | null; expiresAt: Date },
  now: Date,
): InvitationStatus {
  if (row.acceptedAt) return 'accepted';
  if (row.revokedAt) return 'revoked';
  return isExpired(row.expiresAt, now) ? 'expired' : 'pending';
}

/** `jane.doe@example.com` -> `j•••@example.com`: enough for the recipient to recognise it. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 1) return '•••';
  const first = Array.from(email.slice(0, at))[0] ?? '';
  return `${first}•••${email.slice(at)}`;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
