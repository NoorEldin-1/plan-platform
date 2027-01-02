import { createHash } from 'node:crypto';
import type { StorageConfig } from './config.js';
import { ObjectTooLargeError, StorageError } from './errors.js';
import { presign, sha256Hex, signRequest, type SigV4Credentials } from './sigv4.js';

const EMPTY_SHA256 = sha256Hex('');

export interface PresignedUpload {
  url: string;
  method: 'PUT';
  /** The client MUST send these headers (they are signed); the body length is signed as well. */
  headers: Record<string, string>;
  expiresAt: Date;
}

export interface ObjectHead {
  size: number;
  contentType: string | undefined;
}

export interface ObjectStore {
  /** A short-lived PUT URL bound to the exact content type and length. */
  presignPut(
    key: string,
    input: { contentType: string; contentLength: number; now?: Date },
  ): PresignedUpload;
  /** A short-lived GET URL that forces a download under `fileName`. */
  presignGet(
    key: string,
    input: { fileName: string; contentType: string; now?: Date },
  ): { url: string; expiresAt: Date };
  head(key: string): Promise<ObjectHead | null>;
  /** Reads the whole object. Throws when it is larger than `maxBytes` (checked before and while reading). */
  get(key: string, maxBytes: number): Promise<Buffer | null>;
  /**
   * The same object and the same limits, in pieces: nothing is kept in memory. Read it to the end or leave the loop
   * early (that closes the connection).
   */
  openStream(key: string, maxBytes: number): Promise<AsyncIterable<Uint8Array> | null>;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
  /**
   * Allows browsers on `origins` to PUT (upload) and GET (download) through presigned URLs. Needed because the
   * browser talks to the object store directly, from the web origin (S3 bucket CORS; idempotent).
   */
  putBucketCors(origins: readonly string[]): Promise<void>;
  /** Cheap reachability probe for readiness checks. */
  ping(): Promise<void>;
}

const escapeXml = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The bucket CORS document for `origins` (exact origins, or `*` for local tests only). */
export function corsConfiguration(origins: readonly string[]): string {
  return (
    '<CORSConfiguration><CORSRule>' +
    origins.map((o) => `<AllowedOrigin>${escapeXml(o)}</AllowedOrigin>`).join('') +
    '<AllowedMethod>PUT</AllowedMethod><AllowedMethod>GET</AllowedMethod><AllowedMethod>HEAD</AllowedMethod>' +
    '<AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>3000</MaxAgeSeconds>' +
    '</CORSRule></CORSConfiguration>'
  );
}

/** RFC 6266 / 5987 `attachment` disposition with an ASCII fallback. */
export function attachmentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/[";]/g, '_');
  const encoded = encodeURIComponent(fileName).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Passes the pieces on and stops at the limit, whatever length the store declared. */
async function* bounded(
  body: AsyncIterable<Uint8Array> | null,
  maxBytes: number,
): AsyncGenerator<Uint8Array> {
  if (!body) return;
  let total = 0;
  try {
    for await (const chunk of body) {
      total += chunk.byteLength;
      if (total > maxBytes) throw new ObjectTooLargeError('object exceeds the size limit');
      yield chunk;
    }
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw new StorageError(`object store read failed: ${(error as Error).message}`);
  }
}

/** Minimal S3 client (path-style, SigV4) over `fetch`: presign, head, get, put, delete. */
export function createObjectStore(
  config: StorageConfig,
  fetchImpl: typeof fetch = fetch,
): ObjectStore {
  const creds: SigV4Credentials = {
    accessKey: config.accessKey,
    secretKey: config.secretKey,
    region: config.region,
  };
  const path = (key: string): string =>
    `/${config.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const internal = (key: string): string => `${config.endpoint}${path(key)}`;
  const external = (key: string): string => `${config.publicEndpoint}${path(key)}`;

  async function send(
    method: 'GET' | 'PUT' | 'HEAD' | 'DELETE',
    key: string,
    opts: { body?: Buffer; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const url = internal(key);
    const payloadHash = opts.body ? sha256Hex(opts.body) : EMPTY_SHA256;
    const headers = signRequest(creds, {
      method,
      url,
      payloadHash,
      ...(opts.headers ? { headers: opts.headers } : {}),
    });
    delete headers.host; // fetch sets it
    try {
      return await fetchImpl(url, {
        method,
        headers,
        ...(opts.body ? { body: new Uint8Array(opts.body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(config.requestTimeoutMs ?? 60_000),
      });
    } catch (error) {
      throw new StorageError(`object store unreachable: ${(error as Error).message}`);
    }
  }

  async function openStream(
    key: string,
    maxBytes: number,
  ): Promise<AsyncIterable<Uint8Array> | null> {
    const res = await send('GET', key);
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new StorageError(`GET failed with ${res.status}`, res.status);
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel();
      throw new ObjectTooLargeError('object exceeds the size limit');
    }
    return bounded(res.body as unknown as AsyncIterable<Uint8Array> | null, maxBytes);
  }

  return {
    presignPut(key, { contentType, contentLength, now }) {
      const ttl = config.signedUrlTtlSeconds;
      const base = now ?? new Date();
      // content-length is signed too, but clients (browsers, fetch) set it themselves from the body and may not
      // pass it as a header: it is therefore not part of the headers the client is told to send.
      const url = presign(creds, {
        method: 'PUT',
        url: external(key),
        expiresSeconds: ttl,
        signedHeaders: { 'content-type': contentType, 'content-length': String(contentLength) },
        now: base,
      });
      return {
        url,
        method: 'PUT',
        headers: { 'content-type': contentType },
        expiresAt: new Date(base.getTime() + ttl * 1000),
      };
    },
    presignGet(key, { fileName, contentType, now }) {
      const ttl = config.signedUrlTtlSeconds;
      const base = now ?? new Date();
      const url = presign(creds, {
        method: 'GET',
        url: external(key),
        expiresSeconds: ttl,
        query: {
          'response-content-disposition': attachmentDisposition(fileName),
          'response-content-type': contentType,
        },
        now: base,
      });
      return { url, expiresAt: new Date(base.getTime() + ttl * 1000) };
    },
    async head(key) {
      const res = await send('HEAD', key);
      if (res.status === 404) return null;
      if (!res.ok) throw new StorageError(`HEAD failed with ${res.status}`, res.status);
      const size = Number(res.headers.get('content-length'));
      if (!Number.isInteger(size) || size < 0)
        throw new StorageError('object has no usable length');
      return { size, contentType: res.headers.get('content-type') ?? undefined };
    },
    async get(key, maxBytes) {
      const body = await openStream(key, maxBytes);
      if (!body) return null;
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks);
    },
    openStream,
    async put(key, body, contentType) {
      const res = await send('PUT', key, { body, headers: { 'content-type': contentType } });
      await res.body?.cancel();
      if (!res.ok) throw new StorageError(`PUT failed with ${res.status}`, res.status);
    },
    async delete(key) {
      const res = await send('DELETE', key);
      await res.body?.cancel();
      if (!res.ok && res.status !== 404)
        throw new StorageError(`DELETE failed with ${res.status}`, res.status);
    },
    async putBucketCors(origins) {
      if (origins.length === 0) throw new StorageError('at least one origin is required');
      const body = Buffer.from(corsConfiguration(origins), 'utf8');
      const url = `${config.endpoint}/${config.bucket}?cors`;
      const headers = signRequest(creds, {
        method: 'PUT',
        url,
        payloadHash: sha256Hex(body),
        headers: {
          'content-md5': createHash('md5').update(body).digest('base64'),
          'content-type': 'application/xml',
        },
      });
      delete headers.host;
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method: 'PUT',
          headers,
          body: new Uint8Array(body),
          redirect: 'error',
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        throw new StorageError(`object store unreachable: ${(error as Error).message}`);
      }
      await res.body?.cancel();
      if (!res.ok) throw new StorageError(`PUT bucket cors failed with ${res.status}`, res.status);
    },
    async ping() {
      const res = await send('HEAD', '.ping-nonexistent');
      await res.body?.cancel();
      if (res.status !== 404 && !res.ok)
        throw new StorageError(`object store answered ${res.status}`, res.status);
    },
  };
}

export const sha256OfBuffer = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
