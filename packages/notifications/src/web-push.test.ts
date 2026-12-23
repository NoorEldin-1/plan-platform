import { createECDH, createPublicKey, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createWebPushSender,
  encryptPush,
  isPushAuth,
  isPushEndpoint,
  isPushPublicKey,
  loadPushPublicKey,
  loadWebPushConfig,
  vapidAuthorization,
} from './web-push.js';

const bytes = (v: string) => Buffer.from(v, 'base64url');
// The example of RFC 8291, section 5 and appendix A.
const BROWSER = {
  p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
};
const pair = createECDH('prime256v1');
pair.setPrivateKey(bytes('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
const CONFIG = {
  publicKey: pair.getPublicKey().toString('base64url'),
  privateKey: pair.getPrivateKey().toString('base64url'),
  subject: 'mailto:ops@plan.test',
};
const ENV = {
  VAPID_PUBLIC_KEY: CONFIG.publicKey,
  VAPID_PRIVATE_KEY: CONFIG.privateKey,
  VAPID_SUBJECT: CONFIG.subject,
};
const PAYLOAD = { title: 'Ann', body: 'Direct message', lang: 'en', url: '/chat/x', tag: 'chat' };

describe('encryption', () => {
  it('gives exactly the message of RFC 8291', () => {
    const out = encryptPush(BROWSER, Buffer.from('When I grow up, I want to be a watermelon'), {
      salt: bytes('DGv6ra1nlYgDCS1FRnbzlw'),
      pair,
    });
    expect(out.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    );
  });

  it('never uses a key or a salt twice', () => {
    const text = Buffer.from('same');
    expect(encryptPush(BROWSER, text).equals(encryptPush(BROWSER, text))).toBe(false);
  });
});

it('signs who is sending, for one push service and a limited time', () => {
  const now = Date.UTC(2026, 11, 23);
  const header = vapidAuthorization(CONFIG, 'https://fcm.googleapis.com/fcm/send/abc', now);
  const [, token, key] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
  const [head, claims, signature] = token!.split('.') as [string, string, string];
  expect(key).toBe(CONFIG.publicKey);
  expect(JSON.parse(bytes(claims).toString())).toEqual({
    aud: 'https://fcm.googleapis.com',
    exp: now / 1000 + 12 * 3600,
    sub: CONFIG.subject,
  });
  const point = bytes(CONFIG.publicKey);
  const publicKey = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33).toString('base64url'),
    },
  });
  expect(
    verify(
      'sha256',
      Buffer.from(`${head}.${claims}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      bytes(signature),
    ),
  ).toBe(true);
});

describe('what a browser may register', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://wns2-db5p.notify.windows.com/w/?token=abc',
    'https://web.push.apple.com/abc',
  ])('accepts %s', (url) => expect(isPushEndpoint(url)).toBe(true));

  it.each([
    'http://fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'https://user:pw@fcm.googleapis.com/x',
    'https://fcm.googleapis.com.evil.test/x',
    'https://evilpush.services.mozilla.com.evil.test/x',
    'https://169.254.169.254/latest/meta-data',
    'https://localhost/x',
    'file:///etc/passwd',
    'nonsense',
  ])('refuses %s', (url) => expect(isPushEndpoint(url)).toBe(false));

  it('checks the keys', () => {
    expect(isPushPublicKey(BROWSER.p256dh)).toBe(true);
    expect(isPushPublicKey(BROWSER.auth)).toBe(false);
    expect(isPushAuth(BROWSER.auth)).toBe(true);
    expect(isPushAuth('not base64!')).toBe(false);
  });
});

describe('settings', () => {
  it('is off without keys', () => {
    expect(loadPushPublicKey({})).toBeNull();
    expect(loadWebPushConfig({ VAPID_PUBLIC_KEY: ' ' })).toBeNull();
  });
  it('reads a complete setup', () => expect(loadWebPushConfig(ENV)).toEqual(CONFIG));
  it('refuses half a setup, a wrong pair and a bad address', () => {
    expect(() => loadWebPushConfig({ ...ENV, VAPID_PRIVATE_KEY: '' })).toThrow(/together/);
    expect(() => loadWebPushConfig({ ...ENV, VAPID_SUBJECT: 'ops' })).toThrow(/VAPID_SUBJECT/);
    expect(() => loadWebPushConfig({ ...ENV, VAPID_PUBLIC_KEY: BROWSER.p256dh })).toThrow(/belong/);
    expect(() => loadPushPublicKey({ VAPID_PUBLIC_KEY: 'x' })).toThrow(/VAPID_PUBLIC_KEY/);
  });
});

describe('sending', () => {
  const to = { ...BROWSER, endpoint: 'https://fcm.googleapis.com/fcm/send/abc' };
  const answering = (status: number) =>
    vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status })));

  it.each([
    [201, 'sent'],
    [404, 'gone'],
    [410, 'gone'],
    [429, 'failed'],
    [500, 'failed'],
  ] as const)('HTTP %i means %s', async (status, result) => {
    const request = answering(status);
    expect(await createWebPushSender(CONFIG, request).send(to, PAYLOAD, 'topic')).toBe(result);
    const init = request.mock.calls[0]![1]!;
    expect(init.redirect).toBe('error');
    expect(new Headers(init.headers).get('topic')).toBe('topic');
    expect(Buffer.from(init.body as Uint8Array).includes('Direct message')).toBe(false);
  });

  it('a network failure is reported, not thrown', async () => {
    const request = vi.fn<typeof fetch>(() => Promise.reject(new Error('down')));
    expect(await createWebPushSender(CONFIG, request).send(to, PAYLOAD)).toBe('failed');
  });

  it('never calls an address that is not a push service', async () => {
    const request = answering(201);
    const bad = { ...to, endpoint: 'https://localhost/x' };
    expect(await createWebPushSender(CONFIG, request).send(bad, PAYLOAD)).toBe('gone');
    expect(request).not.toHaveBeenCalled();
  });
});
