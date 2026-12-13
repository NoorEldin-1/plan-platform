import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Webhook signatures (incoming hooks and outgoing requests use the same scheme):
 *   X-Plan-Timestamp: <unix seconds>
 *   X-Plan-Delivery:  <delivery id>
 *   X-Plan-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<delivery id>.<raw body>")>
 * The timestamp AND the delivery id are inside the signed bytes: a captured request can neither be replayed with a
 * fresh timestamp nor with a new delivery id (the receiver records each delivery id once), and a receiver refuses
 * timestamps outside the tolerance window.
 */
export const SIGNATURE_HEADER = 'x-plan-signature';
export const TIMESTAMP_HEADER = 'x-plan-timestamp';
export const DELIVERY_HEADER = 'x-plan-delivery';
export const DEFAULT_TOLERANCE_SECONDS = 300;

export function signPayload(
  secret: string,
  timestamp: number,
  deliveryId: string,
  body: Buffer | string,
): string {
  const mac = createHmac('sha256', secret);
  mac.update(`${timestamp}.${deliveryId}.`);
  mac.update(typeof body === 'string' ? Buffer.from(body, 'utf8') : body);
  return `v1=${mac.digest('hex')}`;
}

export type SignatureVerdict = 'ok' | 'malformed' | 'stale' | 'mismatch';

export interface VerifyInput {
  secret: string;
  timestamp: string | undefined;
  signature: string | undefined;
  deliveryId: string;
  body: Buffer;
  now: Date;
  toleranceSeconds?: number;
}

/**
 * Constant-time comparison; never says which part was wrong beyond the verdict class. The signature is checked
 * BEFORE the timestamp window: only a sender holding the secret (or a captured genuine request) learns 'stale'.
 */
export function verifySignature(input: VerifyInput): SignatureVerdict {
  const { timestamp, signature } = input;
  if (!timestamp || !/^\d{1,12}$/.test(timestamp)) return 'malformed';
  if (!signature || !/^v1=[0-9a-f]{64}$/.test(signature)) return 'malformed';
  const ts = Number(timestamp);
  const expected = Buffer.from(signPayload(input.secret, ts, input.deliveryId, input.body), 'utf8');
  const got = Buffer.from(signature, 'utf8');
  if (!(expected.length === got.length && timingSafeEqual(expected, got))) return 'mismatch';
  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  return Math.abs(input.now.getTime() / 1000 - ts) > tolerance ? 'stale' : 'ok';
}

/**
 * Loop prevention across HTTP. Every outbound automation request carries
 *   X-Plan-Chain: v1.<run correlation id>.<hex HMAC-SHA256(platform chain key, "<organization id>.<correlation id>")>
 * When that request comes back to one of the platform's own hooks (directly or through a relay that forwards the
 * header), the hook's run continues the chain of the run that sent it (depth + 1, the sender's workflow in the
 * chain), so a webhook workflow that calls itself is blocked like an event loop. Only the platform can mint a valid
 * marker, and only for its own organization; an invalid or foreign marker is ignored.
 */
export const CHAIN_HEADER = 'x-plan-chain';
const RUN_CORRELATION = /^wfr-[0-9a-f]{32}$/;

const chainMac = (key: string, organizationId: string, correlationId: string): string =>
  createHmac('sha256', key).update(`${organizationId}.${correlationId}`).digest('hex');

export function chainMarker(key: string, organizationId: string, correlationId: string): string {
  return `v1.${correlationId}.${chainMac(key, organizationId, correlationId)}`;
}

/** The sending run's correlation id when `value` is a valid marker of `organizationId`; otherwise null. */
export function readChainMarker(
  key: string,
  organizationId: string,
  value: string | undefined,
): string | null {
  const m = /^v1\.([^.]{1,64})\.([0-9a-f]{64})$/.exec(value ?? '');
  if (!m || !RUN_CORRELATION.test(m[1]!)) return null;
  const expected = Buffer.from(chainMac(key, organizationId, m[1]!), 'utf8');
  const got = Buffer.from(m[2]!, 'utf8');
  return expected.length === got.length && timingSafeEqual(expected, got) ? m[1]! : null;
}
