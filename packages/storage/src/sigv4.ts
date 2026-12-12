import { createHash, createHmac } from 'node:crypto';

/** AWS Signature Version 4 for S3 (path-style, UNSIGNED-PAYLOAD for presigned URLs). No dependencies. */

export interface SigV4Credentials {
  accessKey: string;
  secretKey: string;
  region: string;
}

const hmac = (key: Buffer | string, data: string): Buffer =>
  createHmac('sha256', key).update(data, 'utf8').digest();

export const sha256Hex = (data: Buffer | string): string =>
  createHash('sha256').update(data).digest('hex');

/** RFC 3986 encoding as SigV4 requires (encodeURIComponent leaves !'()* unescaped). */
export const uriEncode = (value: string): string =>
  encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

const amzDate = (now: Date): string =>
  now
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

function signingKey(c: SigV4Credentials, day: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${c.secretKey}`, day), c.region), 's3'), 'aws4_request');
}

function canonicalUri(pathname: string): string {
  return pathname
    .split('/')
    .map((segment) => uriEncode(decodeURIComponent(segment)))
    .join('/');
}

function canonicalQuery(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

export interface PresignInput {
  method: 'GET' | 'PUT';
  /** Absolute URL without query: `http://host:port/bucket/key`. */
  url: string;
  expiresSeconds: number;
  /** Extra query parameters that are signed (e.g. response-content-disposition). */
  query?: Record<string, string>;
  /** Headers the client MUST send with exactly these values (they are part of the signature). */
  signedHeaders?: Record<string, string>;
  now?: Date;
}

/** A query-string presigned URL (valid for `expiresSeconds` from `now`). */
export function presign(c: SigV4Credentials, input: PresignInput): string {
  const now = input.now ?? new Date();
  const url = new URL(input.url);
  const date = amzDate(now);
  const day = date.slice(0, 8);
  const scope = `${day}/${c.region}/s3/aws4_request`;

  const headers: Record<string, string> = { host: url.host };
  for (const [k, v] of Object.entries(input.signedHeaders ?? {}))
    headers[k.toLowerCase()] = v.trim();
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(';');

  const params: Record<string, string> = {
    ...(input.query ?? {}),
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${c.accessKey}/${scope}`,
    'X-Amz-Date': date,
    'X-Amz-Expires': String(input.expiresSeconds),
    'X-Amz-SignedHeaders': signedHeaders,
  };
  const query = canonicalQuery(params);
  const canonical = [
    input.method,
    canonicalUri(url.pathname),
    query,
    names.map((n) => `${n}:${headers[n]}\n`).join(''),
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256Hex(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(c, day)).update(toSign, 'utf8').digest('hex');
  return `${url.origin}${url.pathname}?${query}&X-Amz-Signature=${signature}`;
}

export interface SignRequestInput {
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
  url: string;
  /** Hex sha256 of the body ('' hash for bodiless requests). */
  payloadHash: string;
  headers?: Record<string, string>;
  now?: Date;
}

/** Header-signed request (Authorization header) for the server's own calls. Returns the headers to send. */
export function signRequest(c: SigV4Credentials, input: SignRequestInput): Record<string, string> {
  const now = input.now ?? new Date();
  const url = new URL(input.url);
  const date = amzDate(now);
  const day = date.slice(0, 8);
  const scope = `${day}/${c.region}/s3/aws4_request`;
  const headers: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(input.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()]),
    ),
    host: url.host,
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': date,
  };
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(';');
  const query: Record<string, string> = {};
  url.searchParams.forEach((v, k) => (query[k] = v));
  const canonical = [
    input.method,
    canonicalUri(url.pathname),
    canonicalQuery(query),
    names.map((n) => `${n}:${headers[n]}\n`).join(''),
    signedHeaders,
    input.payloadHash,
  ].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', date, scope, sha256Hex(canonical)].join('\n');
  const signature = createHmac('sha256', signingKey(c, day)).update(toSign, 'utf8').digest('hex');
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}
