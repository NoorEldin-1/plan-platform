import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bytesMatchMime, SUPPORTED_MIME_TYPES } from './content-types.js';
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

describe('types from the extension', () => {
  const all = { ...policy, allowedMimeTypes: SUPPORTED_MIME_TYPES };
  const typeOf = (fileName: string, mimeType: string) =>
    checkIntent(all, intent({ fileName, mimeType })).mimeType;

  it('fills in a missing type and the other names browsers use', () => {
    expect(typeOf('a.docx', 'application/octet-stream')).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(typeOf('a.doc', 'application/octet-stream')).toBe('application/msword');
    expect(typeOf('a.zip', 'application/x-zip-compressed')).toBe('application/zip');
    expect(typeOf('a.csv', 'application/vnd.ms-excel')).toBe('text/csv');
    expect(typeOf('a.xls', 'application/vnd.ms-excel')).toBe('application/vnd.ms-excel');
  });
  it('still refuses programs, pages and a type that contradicts the extension', () => {
    for (const name of ['a.exe', 'a.html', 'a.svg', 'a.js', 'noext'])
      expect(code(() => typeOf(name, 'application/octet-stream'))).toBe('TYPE_NOT_ALLOWED');
    expect(code(() => typeOf('a.docx', 'image/png'))).toBe('EXTENSION_MISMATCH');
    expect(code(() => typeOf('a.docx', 'text/html'))).toBe('TYPE_NOT_ALLOWED');
  });
  it('checks the bytes of every new type: a renamed program is refused', () => {
    const exe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(40, 0)]);
    for (const mime of SUPPORTED_MIME_TYPES) expect(bytesMatchMime(exe, mime), mime).toBe(false);
    expect(bytesMatchMime(Buffer.from('d0cf11e0a1b11ae1', 'hex'), 'application/msword')).toBe(true);
    expect(bytesMatchMime(Buffer.from('{\\rtf1 x}'), 'application/rtf')).toBe(true);
    expect(bytesMatchMime(Buffer.from('526172211a0700', 'hex'), 'application/vnd.rar')).toBe(true);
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
