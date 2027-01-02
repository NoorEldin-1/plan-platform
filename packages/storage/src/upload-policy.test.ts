import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { bytesMatchMime, HEAD_BYTES, SUPPORTED_MIME_TYPES } from './content-types.js';
import {
  checkIntent,
  verifyContent,
  verifyContentStream,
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

describe('verifyContentStream', () => {
  const all = { ...policy, maxBytes: 20_000, allowedMimeTypes: SUPPORTED_MIME_TYPES };
  const arabic = Buffer.from('مرحبا بكم في المنصة 🎉\n'.repeat(200));
  const samples: [name: string, mime: string, bytes: Buffer][] = [
    ['png', 'image/png', PNG],
    ['pdf with leading noise', 'application/pdf', Buffer.from(`${' '.repeat(1000)}%PDF-1.7 x`)],
    ['pdf marker too late', 'application/pdf', Buffer.from(`${' '.repeat(1030)}%PDF-1.7 x`)],
    ['text with long characters', 'text/plain', arabic],
    ['text with a byte order mark', 'text/csv', Buffer.from('\ufeffa,b\n1,2\n')],
    ['text cut inside a character', 'text/plain', arabic.subarray(0, 5)],
    ['binary far behind text', 'text/plain', Buffer.from(`${'a'.repeat(9000)}\0`)],
    [
      'invalid bytes far behind text',
      'application/json',
      Buffer.from(`${'a'.repeat(9000)}\xff`, 'latin1'),
    ],
    ['a page named png', 'image/png', Buffer.from('<html></html>')],
  ];
  async function* pieces(bytes: Buffer, size: number) {
    for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
  }
  const streamCode = async (...args: Parameters<typeof verifyContentStream>) => {
    try {
      await verifyContentStream(...args);
    } catch (e) {
      return e instanceof UploadRejectedError ? e.code : `other:${String(e)}`;
    }
    return undefined;
  };

  it('gives the same answer as verifyContent, however the body is cut', async () => {
    for (const [name, mimeType, bytes] of samples) {
      const right: CheckedIntent = {
        fileName: 'a',
        mimeType,
        sizeBytes: bytes.length,
        sha256: sha(bytes),
      };
      const cases: [Parameters<typeof verifyContent>[0], CheckedIntent][] = [
        [all, right],
        [all, { ...right, sizeBytes: bytes.length + 1 }],
        [all, { ...right, sha256: 'a'.repeat(64) }],
        [{ ...all, maxBytes: bytes.length - 1 }, right],
        [{ ...all, allowedMimeTypes: ['video/mp4'] }, right],
      ];
      for (const [p, i] of cases) {
        const expected = code(() => verifyContent(p, i, bytes));
        for (const size of [1, 7, 65_536])
          expect(await streamCode(p, i, pieces(bytes, size)), `${name}, ${size}`).toBe(expected);
      }
    }
  });

  it('hashes and checks the type without retaining the body, and stops reading at the limit', async () => {
    const chunk = new Uint8Array(1000).fill(97);
    let sent = 0;
    async function* endless() {
      for (;;) {
        sent += chunk.length;
        yield chunk; // the same buffer every time: a verifier that kept chunks would still only see this one
      }
    }
    const i: CheckedIntent = { fileName: 'a', mimeType: 'text/plain', sizeBytes: 5, sha256: 'x' };
    expect(await streamCode({ ...all, maxBytes: 10_000 }, i, endless())).toBe('SIZE_EXCEEDED');
    expect(sent).toBe(11_000);
  });

  it('no content rule reads past the part of the file that is kept', () => {
    for (const mime of SUPPORTED_MIME_TYPES) {
      if (['text/plain', 'text/csv', 'application/json'].includes(mime)) continue;
      const late = Buffer.concat([Buffer.alloc(HEAD_BYTES, 0x20), PNG, Buffer.from('%PDF-')]);
      expect(bytesMatchMime(late, mime), mime).toBe(false);
    }
  });
});
