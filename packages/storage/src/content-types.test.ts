import { describe, expect, it } from 'vitest';
import {
  SUPPORTED_MIME_TYPES,
  bytesMatchMime,
  extensionMatchesMime,
  normalizeMime,
  sanitizeFileName,
} from './content-types.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n');
const MP4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([1, 0, 0, 0]),
  Buffer.from('WEBPVP8 '),
]);
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]);

describe('content verification', () => {
  it('accepts content that matches its type', () => {
    expect(bytesMatchMime(PNG, 'image/png')).toBe(true);
    expect(bytesMatchMime(JPEG, 'image/jpeg')).toBe(true);
    expect(bytesMatchMime(PDF, 'application/pdf')).toBe(true);
    expect(bytesMatchMime(MP4, 'video/mp4')).toBe(true);
    expect(bytesMatchMime(WEBP, 'image/webp')).toBe(true);
    expect(bytesMatchMime(ZIP, 'application/zip')).toBe(true);
    expect(bytesMatchMime(Buffer.from('OggS\0\x02'), 'audio/ogg')).toBe(true);
    expect(bytesMatchMime(Buffer.from('a,b\n1,2\n'), 'text/csv')).toBe(true);
    expect(bytesMatchMime(Buffer.from('مرحبا\n'), 'text/plain')).toBe(true);
  });

  it('rejects spoofed content', () => {
    // a Windows executable, an HTML page and a script, each claiming to be an image or a document
    const exe = Buffer.from('MZ\x90\x00\x03\x00', 'latin1');
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    expect(bytesMatchMime(exe, 'image/png')).toBe(false);
    expect(bytesMatchMime(html, 'image/jpeg')).toBe(false);
    expect(bytesMatchMime(html, 'application/pdf')).toBe(false);
    expect(bytesMatchMime(PNG, 'image/jpeg')).toBe(false);
    expect(bytesMatchMime(exe, 'text/plain')).toBe(false); // NUL byte
    expect(bytesMatchMime(Buffer.from([0xff, 0xfe, 0xfd]), 'text/plain')).toBe(false); // invalid UTF-8
    expect(bytesMatchMime(Buffer.alloc(0), 'text/plain')).toBe(false);
  });

  it('cannot verify, so never accepts, a type it does not know', () => {
    expect(bytesMatchMime(Buffer.from('<svg/>'), 'image/svg+xml')).toBe(false);
    expect(SUPPORTED_MIME_TYPES).not.toContain('text/html');
    expect(SUPPORTED_MIME_TYPES).not.toContain('image/svg+xml');
    expect(SUPPORTED_MIME_TYPES).not.toContain('application/javascript');
  });

  it('ties the extension to the type', () => {
    expect(extensionMatchesMime('photo.PNG', 'image/png')).toBe(true);
    expect(extensionMatchesMime('photo.jpeg', 'image/jpeg')).toBe(true);
    expect(extensionMatchesMime('photo.exe', 'image/png')).toBe(false);
    expect(extensionMatchesMime('photo', 'image/png')).toBe(false);
    expect(extensionMatchesMime('.png', 'image/png')).toBe(false);
    expect(extensionMatchesMime('a.png.exe', 'image/png')).toBe(false);
  });

  it('normalizes media types', () => {
    expect(normalizeMime('Image/PNG; charset=binary')).toBe('image/png');
    expect(normalizeMime('not a type')).toBeNull();
    expect(normalizeMime('')).toBeNull();
  });

  it('sanitizes names for display', () => {
    expect(sanitizeFileName('..\\..\\etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('a\u0000b‮.png')).toBe('ab.png');
    expect(sanitizeFileName('   ')).toBe('file');
    expect(sanitizeFileName('..')).toBe('file');
    const long = `${'x'.repeat(400)}.pdf`;
    const out = sanitizeFileName(long);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.endsWith('.pdf')).toBe(true);
  });
});
