import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkIntent,
  verifyContent,
  UploadRejectedError,
  type CheckedIntent,
} from './upload-policy.js';

const policy = {
  maxBytes: 1000,
  allowedMimeTypes: ['image/png', 'text/plain'],
  maxPendingPerMember: 5,
};
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(20, 1),
]);
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof UploadRejectedError ? e.code : `other:${String(e)}`;
  }
  return undefined;
};

const intent = (over: Partial<Parameters<typeof checkIntent>[1]> = {}) => ({
  fileName: 'a.png',
  mimeType: 'image/png',
  sizeBytes: PNG.length,
  sha256: sha(PNG),
  ...over,
});

describe('checkIntent', () => {
  it('accepts a valid declaration and normalizes it', () => {
    const ok = checkIntent(
      policy,
      intent({ mimeType: 'IMAGE/PNG', sha256: sha(PNG).toUpperCase(), fileName: 'x/y/a.png' }),
    );
    expect(ok).toEqual({
      fileName: 'a.png',
      mimeType: 'image/png',
      sizeBytes: PNG.length,
      sha256: sha(PNG),
    });
  });
  it('rejects types outside the allowlist, oversize, empty and malformed checksums', () => {
    expect(
      code(() => checkIntent(policy, intent({ mimeType: 'application/pdf', fileName: 'a.pdf' }))),
    ).toBe('TYPE_NOT_ALLOWED');
    expect(
      code(() => checkIntent(policy, intent({ mimeType: 'text/html', fileName: 'a.html' }))),
    ).toBe('TYPE_NOT_ALLOWED');
    expect(code(() => checkIntent(policy, intent({ sizeBytes: 1001 })))).toBe('SIZE_EXCEEDED');
    expect(code(() => checkIntent(policy, intent({ sizeBytes: 0 })))).toBe('SIZE_INVALID');
    expect(code(() => checkIntent(policy, intent({ sizeBytes: 1.5 })))).toBe('SIZE_INVALID');
    expect(code(() => checkIntent(policy, intent({ sha256: 'abc' })))).toBe('CHECKSUM_INVALID');
    expect(code(() => checkIntent(policy, intent({ fileName: 'a.exe' })))).toBe(
      'EXTENSION_MISMATCH',
    );
  });
});

describe('verifyContent', () => {
  const checked: CheckedIntent = {
    fileName: 'a.png',
    mimeType: 'image/png',
    sizeBytes: PNG.length,
    sha256: sha(PNG),
  };
  it('accepts the declared bytes', () => {
    expect(code(() => verifyContent(policy, checked, PNG))).toBeUndefined();
  });
  it('rejects a different size, a different checksum and spoofed content', () => {
    expect(code(() => verifyContent(policy, checked, Buffer.concat([PNG, Buffer.from('x')])))).toBe(
      'SIZE_MISMATCH',
    );
    const tampered = Buffer.from(PNG);
    tampered[tampered.length - 1] = 9;
    expect(code(() => verifyContent(policy, checked, tampered))).toBe('CHECKSUM_MISMATCH');
    const html = Buffer.from('<html>'.padEnd(PNG.length, ' '));
    expect(code(() => verifyContent(policy, { ...checked, sha256: sha(html) }, html))).toBe(
      'CONTENT_TYPE_MISMATCH',
    );
  });
  it('re-applies the current policy', () => {
    expect(
      code(() => verifyContent({ ...policy, allowedMimeTypes: ['text/plain'] }, checked, PNG)),
    ).toBe('TYPE_NOT_ALLOWED');
    expect(code(() => verifyContent({ ...policy, maxBytes: 5 }, checked, PNG))).toBe(
      'SIZE_EXCEEDED',
    );
  });
});
