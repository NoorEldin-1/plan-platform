import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Webhook signatures (incoming hooks and outgoing requests use the same scheme):
 *   X-Plan-Timestamp: <unix seconds>
 *   X-Plan-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>
 * The timestamp is inside the signed bytes, so a captured request cannot be replayed with a fresh timestamp, and a
 * receiver refuses timestamps outside the tolerance window.
 */
export const SIGNATURE_HEADER = 'x-plan-signature';
export const TIMESTAMP_HEADER = 'x-plan-timestamp';
export const DELIVERY_HEADER = 'x-plan-delivery';
export const DEFAULT_TOLERANCE_SECONDS = 300;

export function signPayload(secret: string, timestamp: number, body: Buffer | string): string {
  const mac = createHmac('sha256', secret);
  mac.update(`${timestamp}.`);
  mac.update(typeof body === 'string' ? Buffer.from(body, 'utf8') : body);
  return `v1=${mac.digest('hex')}`;
}

export type SignatureVerdict = 'ok' | 'malformed' | 'stale' | 'mismatch';

export interface VerifyInput {
  secret: string;
  timestamp: string | undefined;
  signature: string | undefined;
  body: Buffer;
  now: Date;
  toleranceSeconds?: number;
}

/** Constant-time comparison; never says which part was wrong beyond the verdict class. */
export function verifySignature(input: VerifyInput): SignatureVerdict {
  const { timestamp, signature } = input;
  if (!timestamp || !/^\d{1,12}$/.test(timestamp)) return 'malformed';
  if (!signature || !/^v1=[0-9a-f]{64}$/.test(signature)) return 'malformed';
  const ts = Number(timestamp);
  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(input.now.getTime() / 1000 - ts) > tolerance) return 'stale';
  const expected = Buffer.from(signPayload(input.secret, ts, input.body), 'utf8');
  const got = Buffer.from(signature, 'utf8');
  return expected.length === got.length && timingSafeEqual(expected, got) ? 'ok' : 'mismatch';
}
