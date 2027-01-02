import { describe, expect, it } from 'vitest';
import { attachmentDisposition, createObjectStore } from './s3.js';
import { StorageError } from './errors.js';
import { finalKey, incomingKey } from './keys.js';

const config = {
  endpoint: 'http://s3.internal:8333',
  publicEndpoint: 'https://files.example.com',
  region: 'us-east-1',
  bucket: 'plan',
  accessKey: 'ak',
  secretKey: 'sk',
  signedUrlTtlSeconds: 120,
};
const ORG = '11111111-1111-4111-8111-111111111111';
const FILE = '22222222-2222-4222-8222-222222222222';

describe('object store', () => {
  it('presigned URLs name the PUBLIC endpoint, expire, and bind type and length', () => {
    const store = createObjectStore(config);
    const now = new Date('2026-01-01T00:00:00Z');
    const put = store.presignPut(incomingKey(ORG, FILE), {
      contentType: 'image/png',
      contentLength: 42,
      now,
    });
    expect(put.url.startsWith(`https://files.example.com/plan/incoming/${ORG}/${FILE}?`)).toBe(
      true,
    );
    expect(put.url).toContain('X-Amz-Expires=120');
    expect(put.headers).toEqual({ 'content-type': 'image/png' });
    expect(put.url).toContain('X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost');
    expect(put.expiresAt.toISOString()).toBe('2026-01-01T00:02:00.000Z');
    const get = store.presignGet(finalKey(ORG, FILE), {
      fileName: 'a b.png',
      contentType: 'image/png',
      now,
    });
    expect(get.url).toContain('response-content-disposition=attachment');
    expect(get.url).not.toContain('s3.internal');
  });

  it('keys are built from UUIDs only', () => {
    expect(() => incomingKey('../etc', FILE)).toThrow(/UUID/);
    expect(() => finalKey(ORG, `${FILE}/../x`)).toThrow(/UUID/);
    expect(finalKey(ORG, FILE)).toBe(`files/${ORG}/${FILE}`);
  });

  it('refuses redirects, reports non-2xx and bounds reads', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (url.includes('big'))
        return new Response(new Uint8Array(50), { headers: { 'content-length': '50' } });
      if (url.includes('lie')) return new Response(new Uint8Array(50)); // no content-length: caught while reading
      if (url.includes('missing')) return new Response(null, { status: 404 });
      return new Response('denied', { status: 403 });
    }) as unknown as typeof fetch;
    const store = createObjectStore(config, fake);
    await expect(store.get('big', 10)).rejects.toThrow(/size limit/);
    await expect(store.get('lie', 10)).rejects.toThrow(/size limit/);
    expect(await store.get('missing', 10)).toBeNull();
    const drain = async (key: string) => {
      for await (const _ of (await store.openStream(key, 10))!);
    };
    await expect(drain('big')).rejects.toThrow(/size limit/);
    await expect(drain('lie')).rejects.toThrow(/size limit/);
    expect(await store.openStream('missing', 10)).toBeNull();
    await expect(store.openStream('x', 10)).rejects.toBeInstanceOf(StorageError);
    expect(await store.head('missing')).toBeNull();
    await expect(store.head('x')).rejects.toBeInstanceOf(StorageError);
    expect(calls[0]?.init.redirect).toBe('error');
    expect((calls[0]?.init.headers as Record<string, string>).authorization).toMatch(
      /^AWS4-HMAC-SHA256 /,
    );
    expect(calls[0]?.url.startsWith('http://s3.internal:8333/plan/')).toBe(true);
  });
});

describe('attachmentDisposition', () => {
  it('forces a download and neutralizes quotes, semicolons and non-ASCII', () => {
    const v = attachmentDisposition('تقرير "final";v1.pdf');
    expect(v.startsWith('attachment; filename="')).toBe(true);
    expect(v).not.toMatch(/filename="[^"]*[";][^"]*"[^;]/);
    expect(v).toContain("filename*=UTF-8''%D8%AA");
    expect(v).not.toMatch(/[\r\n]/);
  });
});
