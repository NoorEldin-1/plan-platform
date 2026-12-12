import { describe, expect, it } from 'vitest';
import { presign, signRequest, uriEncode } from './sigv4.js';

const CREDS = {
  accessKey: 'AKIAIOSFODNN7EXAMPLE',
  secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
};

describe('SigV4', () => {
  it('reproduces the AWS documentation vector for a presigned GET', () => {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
    const url = presign(CREDS, {
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      expiresSeconds: 86400,
      now: new Date('2013-05-24T00:00:00Z'),
    });
    expect(url).toContain(
      'X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    );
    expect(url).toContain('X-Amz-Expires=86400');
  });

  it('reproduces the AWS documentation vector for a header-signed GET with a Range', () => {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html (GET Object)
    const headers = signRequest(CREDS, {
      method: 'GET',
      url: 'https://examplebucket.s3.amazonaws.com/test.txt',
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      headers: { range: 'bytes=0-9' },
      now: new Date('2013-05-24T00:00:00Z'),
    });
    expect(headers.authorization).toContain(
      'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it('signs extra headers and query parameters (they cannot be altered afterwards)', () => {
    const base = {
      method: 'PUT' as const,
      url: 'http://localhost:8333/bucket/incoming/a/b',
      expiresSeconds: 60,
      now: new Date('2026-01-01T00:00:00Z'),
    };
    const a = presign(CREDS, {
      ...base,
      signedHeaders: { 'content-type': 'image/png', 'content-length': '10' },
    });
    const b = presign(CREDS, {
      ...base,
      signedHeaders: { 'content-type': 'image/png', 'content-length': '11' },
    });
    expect(a).toContain('X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost');
    expect(a.split('X-Amz-Signature=')[1]).not.toBe(b.split('X-Amz-Signature=')[1]);
  });

  it('encodes per RFC 3986', () => {
    expect(uriEncode("a b/c!'()*")).toBe('a%20b%2Fc%21%27%28%29%2A');
  });
});
