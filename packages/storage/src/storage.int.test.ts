import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClamavScanner, type Scanner } from './clamav.js';
import { createObjectStore, type ObjectStore } from './s3.js';
import {
  startClamav,
  startSeaweedFs,
  eicarTestFile,
  type TestObjectStore,
  type TestScanner,
} from './testing.js';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 3),
]);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('real SeaweedFS + ClamAV', () => {
  let s3: TestObjectStore;
  let av: TestScanner;
  let store: ObjectStore;
  let scanner: Scanner;

  beforeAll(async () => {
    [s3, av] = await Promise.all([startSeaweedFs(), startClamav()]);
    store = createObjectStore(s3.config);
    scanner = createClamavScanner(av.config);
  });
  afterAll(async () => {
    await Promise.all([s3?.stop(), av?.stop()]);
  });

  it('round-trips an object through server-side put / head / get / delete', async () => {
    await store.put('t/roundtrip', PNG, 'image/png');
    expect(await store.head('t/roundtrip')).toMatchObject({ size: PNG.length });
    expect((await store.get('t/roundtrip', 1000))?.equals(PNG)).toBe(true);
    await expect(store.get('t/roundtrip', 10)).rejects.toThrow(/size limit/);
    await store.delete('t/roundtrip');
    expect(await store.head('t/roundtrip')).toBeNull();
    expect(await store.get('t/roundtrip', 1000)).toBeNull();
    await store.ping();
  });

  it('a presigned PUT stores the object; the signed headers are enforced', async () => {
    const put = store.presignPut('t/presigned', {
      contentType: 'image/png',
      contentLength: PNG.length,
    });
    const ok = await fetch(put.url, {
      method: 'PUT',
      headers: put.headers,
      body: new Uint8Array(PNG),
    });
    expect(ok.status).toBe(200);
    expect((await store.get('t/presigned', 1000))?.equals(PNG)).toBe(true);

    // a different content type than the one signed is refused
    const wrongType = await fetch(put.url, {
      method: 'PUT',
      headers: { ...put.headers, 'content-type': 'text/html' },
      body: new Uint8Array(PNG),
    });
    expect(wrongType.status).toBe(403);
    // a larger body than the one signed is refused
    const big = store.presignPut('t/presigned-big', {
      contentType: 'image/png',
      contentLength: 10,
    });
    const tooBig = await fetch(big.url, {
      method: 'PUT',
      headers: big.headers,
      body: new Uint8Array(PNG),
    });
    expect(tooBig.ok).toBe(false);
    expect(await store.head('t/presigned-big')).toBeNull();
    // a tampered signature is refused (the first hex digit is always changed, never replaced by itself)
    const forged = await fetch(
      put.url.replace(
        /X-Amz-Signature=(.)/,
        (_m, c: string) => `X-Amz-Signature=${c === '0' ? '1' : '0'}`,
      ),
      {
        method: 'PUT',
        headers: put.headers,
        body: new Uint8Array(PNG),
      },
    );
    expect(forged.status).toBe(403);
  });

  it('an expired presigned URL fails (upload and download)', async () => {
    const short = createObjectStore({ ...s3.config, signedUrlTtlSeconds: 1 });
    await store.put('t/expiring', PNG, 'image/png');
    const put = short.presignPut('t/expiring-put', {
      contentType: 'image/png',
      contentLength: PNG.length,
    });
    const get = short.presignGet('t/expiring', { fileName: 'a.png', contentType: 'image/png' });
    // valid right now...
    expect((await fetch(get.url)).status).toBe(200);
    await sleep(2500);
    // ...and refused once the second is over
    expect((await fetch(get.url)).status).toBe(403);
    const late = await fetch(put.url, {
      method: 'PUT',
      headers: put.headers,
      body: new Uint8Array(PNG),
    });
    expect(late.status).toBe(403);
    expect(await store.head('t/expiring-put')).toBeNull();
  });

  it('a presigned GET forces a download with the requested name', async () => {
    await store.put('t/download', PNG, 'application/octet-stream');
    const { url } = store.presignGet('t/download', {
      fileName: 'تقرير.png',
      contentType: 'image/png',
    });
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('attachment;');
    expect(res.headers.get('content-disposition')).toContain("filename*=UTF-8''%D8%AA");
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    // a URL signed for one key does not open another
    const other = url.replace('t/download', 't/presigned');
    expect((await fetch(other)).status).toBe(403);
  });

  it('bucket CORS lets a browser origin PUT through a presigned URL (preflight + request)', async () => {
    const strict = createObjectStore(s3.config);
    await strict.putBucketCors(['http://localhost:3107']);
    const put = strict.presignPut('t/cors', {
      contentType: 'image/png',
      contentLength: PNG.length,
    });
    const pre = await fetch(put.url, {
      method: 'OPTIONS',
      headers: {
        origin: 'http://localhost:3107',
        'access-control-request-method': 'PUT',
        'access-control-request-headers': 'content-type',
      },
    });
    expect(pre.status).toBeLessThan(300);
    expect(pre.headers.get('access-control-allow-origin')).toBe('http://localhost:3107');
    expect(pre.headers.get('access-control-allow-methods')).toContain('PUT');
    const res = await fetch(put.url, {
      method: 'PUT',
      headers: { ...put.headers, origin: 'http://localhost:3107' },
      body: new Uint8Array(PNG),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:3107');
    // another origin is not allowed
    const other = await fetch(put.url, {
      method: 'OPTIONS',
      headers: { origin: 'http://evil.example', 'access-control-request-method': 'PUT' },
    });
    expect(other.headers.get('access-control-allow-origin')).not.toBe('http://evil.example');
  });

  it('ClamAV: a clean file passes and the EICAR test file is detected', async () => {
    expect(await scanner.scan(PNG)).toEqual({ status: 'clean' });
    const verdict = await scanner.scan(eicarTestFile());
    expect(verdict.status).toBe('infected');
    if (verdict.status === 'infected') expect(verdict.signature).toMatch(/EICAR/i);
  });
});
