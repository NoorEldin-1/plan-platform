import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
  type ECDH,
} from 'node:crypto';
import { NotificationsConfigError } from './config.js';

/**
 * Web push (notifications of the browser itself): RFC 8291 encryption and RFC 8292 (VAPID) identification on Node's
 * own crypto. The push service of the browser vendor carries the message and cannot read it.
 */

type Env = Record<string, string | undefined>;

export interface WebPushConfig {
  publicKey: string;
  privateKey: string;
  /** Who operates this server, for the push service: a `mailto:` or `https:` address. */
  subject: string;
}

export interface PushSubscriptionKeys {
  endpoint: string;
  /** Public key of the browser (base64url, 65 bytes). */
  p256dh: string;
  /** Shared secret of the subscription (base64url, 16 bytes). */
  auth: string;
}

/** What `/sw.js` shows. Names only, never the text of a message. */
export interface PushPayload {
  title: string;
  body: string;
  lang: string;
  /** Path inside the app. */
  url: string;
  /** A newer notification with the same tag replaces the older one. */
  tag: string;
}

/** `gone`: the browser gave the subscription up; it must be deleted. */
export type PushResult = 'sent' | 'gone' | 'failed';

export interface WebPushSender {
  send(to: PushSubscriptionKeys, payload: PushPayload, topic?: string): Promise<PushResult>;
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const TTL_SECONDS = 4 * 3600;
const RECORD_SIZE = 4096;

const decode = (value: string): Buffer => Buffer.from(value, 'base64url');
const hkdf = (secret: Buffer, salt: Buffer, info: Buffer | string, length: number): Buffer =>
  Buffer.from(hkdfSync('sha256', secret, salt, info, length));

/** An uncompressed P-256 point. */
export const isPushPublicKey = (value: string): boolean => {
  if (!BASE64URL.test(value)) return false;
  const bytes = decode(value);
  return bytes.length === 65 && bytes[0] === 4;
};
export const isPushAuth = (value: string): boolean =>
  BASE64URL.test(value) && decode(value).length === 16;

/**
 * True for the push services of Chrome, Edge, Firefox and Safari. The address comes from the browser and this server
 * posts to it, so nothing else may be named (SSRF).
 */
export function isPushEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  const host = url.hostname;
  return (
    host === 'fcm.googleapis.com' ||
    host === 'jmt17.google.com' ||
    host === 'web.push.apple.com' ||
    host.endsWith('.push.apple.com') ||
    host.endsWith('.push.services.mozilla.com') ||
    host.endsWith('.notify.windows.com')
  );
}

/** The key browsers subscribe with, or null when web push is not set up here. */
export function loadPushPublicKey(env: Env = process.env): string | null {
  const key = env.VAPID_PUBLIC_KEY?.trim();
  if (!key) return null;
  if (!isPushPublicKey(key))
    throw new NotificationsConfigError('VAPID_PUBLIC_KEY must be a base64url P-256 public key');
  return key;
}

/** Everything the sender needs, or null when web push is not set up. Half a setup is an error, not "off". */
export function loadWebPushConfig(env: Env = process.env): WebPushConfig | null {
  const publicKey = loadPushPublicKey(env);
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey && !privateKey) return null;
  const subject = env.VAPID_SUBJECT?.trim();
  if (!publicKey || !privateKey || !subject)
    throw new NotificationsConfigError(
      'VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT must be set together',
    );
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject))
    throw new NotificationsConfigError('VAPID_SUBJECT must be a mailto: or https: address');
  let derived: string | null = null;
  try {
    const pair = createECDH('prime256v1');
    pair.setPrivateKey(decode(privateKey));
    derived = pair.getPublicKey().toString('base64url');
  } catch {
    // reported below, without the value
  }
  if (derived !== publicKey)
    throw new NotificationsConfigError('VAPID_PRIVATE_KEY does not belong to VAPID_PUBLIC_KEY');
  return { publicKey, privateKey, subject };
}

/** RFC 8291 `aes128gcm`: one record that only the browser of this subscription can open. */
export function encryptPush(
  to: Pick<PushSubscriptionKeys, 'p256dh' | 'auth'>,
  plaintext: Buffer,
  fixed?: { salt: Buffer; pair: ECDH },
): Buffer {
  const browserKey = decode(to.p256dh);
  const salt = fixed?.salt ?? randomBytes(16);
  const pair = fixed?.pair ?? createECDH('prime256v1');
  if (!fixed) pair.generateKeys();
  const ownKey = pair.getPublicKey();
  const secret = hkdf(
    pair.computeSecret(browserKey),
    decode(to.auth),
    Buffer.concat([Buffer.from('WebPush: info\0'), browserKey, ownKey]),
    32,
  );
  const key = hkdf(secret, salt, 'Content-Encoding: aes128gcm\0', 16);
  const nonce = hkdf(secret, salt, 'Content-Encoding: nonce\0', 12);
  const header = Buffer.alloc(5);
  header.writeUInt32BE(RECORD_SIZE, 0);
  header.writeUInt8(ownKey.length, 4);
  const cipher = createCipheriv('aes-128-gcm', key, nonce);
  return Buffer.concat([
    salt,
    header,
    ownKey,
    cipher.update(plaintext),
    // the mark of the last record
    cipher.update(Buffer.from([2])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

/** RFC 8292: tells the push service who sends. Valid for 12 hours and for that service only. */
export function vapidAuthorization(
  config: WebPushConfig,
  endpoint: string,
  now = Date.now(),
): string {
  const point = decode(config.publicKey);
  const key = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: config.privateKey,
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33).toString('base64url'),
    },
  });
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 3600,
    sub: config.subject,
  })}`;
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${config.publicKey}`;
}

export function createWebPushSender(
  config: WebPushConfig,
  request: typeof fetch = fetch,
): WebPushSender {
  return {
    async send(to, payload, topic) {
      if (!isPushEndpoint(to.endpoint)) return 'gone';
      try {
        const response = await request(to.endpoint, {
          method: 'POST',
          headers: {
            authorization: vapidAuthorization(config, to.endpoint),
            'content-encoding': 'aes128gcm',
            'content-type': 'application/octet-stream',
            ttl: String(TTL_SECONDS),
            urgency: 'high',
            ...(topic ? { topic } : {}),
          },
          body: new Uint8Array(encryptPush(to, Buffer.from(JSON.stringify(payload)))),
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
        await response.body?.cancel();
        if (response.status === 404 || response.status === 410) return 'gone';
        return response.ok ? 'sent' : 'failed';
      } catch {
        return 'failed';
      }
    },
  };
}
