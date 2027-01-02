/**
 * Content-type policy. A file is accepted only when ALL of these agree:
 *   1. the declared MIME type is on the (configurable) allowlist,
 *   2. the file name's extension belongs to that MIME type,
 *   3. the bytes themselves look like that type (magic bytes / valid text): a renamed executable or HTML page
 *      declared as image/png is rejected.
 * Types without a content check here can not be allowlisted, so configuration can never open a hole.
 */

interface TypeRule {
  extensions: readonly string[];
  /** Other names browsers and operating systems give this type. */
  aliases?: readonly string[];
  /**
   * `head`: the first `HEAD_BYTES` bytes decide (no rule reads further). `text`: every byte has to be text, so the
   * whole file is read.
   */
  kind: 'head' | 'text';
  matches(bytes: Uint8Array): boolean;
}

/** What a `head` rule may look at; the longest one (PDF) reads the first 1024 bytes. */
export const HEAD_BYTES = 4096;

const startsWith = (b: Uint8Array, sig: readonly number[], offset = 0): boolean =>
  b.length >= offset + sig.length && sig.every((v, i) => b[offset + i] === v);
const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

// Binary control characters: none of them belongs in text (tab, CR, LF and FF do).
// eslint-disable-next-line no-control-regex
const BINARY_CONTROL = /[\u0000-\u0008\u000b\u000e-\u001f\u007f]/;

/** Checks that a body is valid UTF-8 without binary control characters, one piece at a time. */
class TextCheck {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });
  private ok = true;

  push(bytes: Uint8Array): void {
    this.step(bytes, true);
  }
  /** True when everything pushed was text. A character cut off at the very end is not. */
  finish(): boolean {
    this.step(new Uint8Array(0), false);
    return this.ok;
  }
  private step(bytes: Uint8Array, stream: boolean): void {
    if (!this.ok) return;
    try {
      this.ok = !BINARY_CONTROL.test(this.decoder.decode(bytes, { stream }));
    } catch {
      this.ok = false;
    }
  }
}

function isPlainText(bytes: Uint8Array): boolean {
  const check = new TextCheck();
  check.push(bytes);
  return check.finish();
}

const zip = (b: Uint8Array): boolean =>
  startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06]);

/** Container of the old Office formats (doc, xls, ppt, msg). */
const ole = (b: Uint8Array): boolean =>
  startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
/** ISO media container with one of the given major brands. */
const isoMedia = (b: Uint8Array, brands: readonly string[]): boolean =>
  startsWith(b, ascii('ftyp'), 4) && brands.some((x) => startsWith(b, ascii(x), 8));

const RULES: Readonly<Record<string, TypeRule>> = {
  'image/png': {
    extensions: ['png'],
    kind: 'head',
    matches: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  'image/jpeg': {
    extensions: ['jpg', 'jpeg'],
    kind: 'head',
    matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  },
  'image/gif': {
    extensions: ['gif'],
    kind: 'head',
    matches: (b) => startsWith(b, ascii('GIF87a')) || startsWith(b, ascii('GIF89a')),
  },
  'image/webp': {
    extensions: ['webp'],
    kind: 'head',
    matches: (b) => startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WEBP'), 8),
  },
  'application/pdf': {
    extensions: ['pdf'],
    kind: 'head',
    matches: (b) => {
      const head = new TextDecoder('latin1').decode(b.subarray(0, 1024));
      return head.includes('%PDF-');
    },
  },
  'video/mp4': {
    extensions: ['mp4', 'm4v'],
    kind: 'head',
    matches: (b) => startsWith(b, ascii('ftyp'), 4),
  },
  'text/plain': {
    extensions: ['txt', 'md', 'markdown', 'log'],
    aliases: ['text/markdown', 'text/x-markdown', 'text/x-log'],
    kind: 'text',
    matches: isPlainText,
  },
  'text/csv': {
    extensions: ['csv'],
    aliases: ['application/vnd.ms-excel', 'application/csv', 'text/plain'],
    kind: 'text',
    matches: isPlainText,
  },
  'application/json': {
    extensions: ['json'],
    aliases: ['text/json', 'text/plain'],
    kind: 'text',
    matches: isPlainText,
  },
  'application/zip': {
    extensions: ['zip'],
    aliases: ['application/x-zip-compressed', 'application/x-zip'],
    kind: 'head',
    matches: zip,
  },
  'application/vnd.rar': {
    extensions: ['rar'],
    aliases: ['application/x-rar-compressed', 'application/x-rar', 'application/x-compressed'],
    kind: 'head',
    matches: (b) => startsWith(b, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]),
  },
  'application/x-7z-compressed': {
    extensions: ['7z'],
    aliases: ['application/x-compressed'],
    kind: 'head',
    matches: (b) => startsWith(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]),
  },
  'application/msword': { extensions: ['doc'], kind: 'head', matches: ole },
  'application/vnd.ms-excel': { extensions: ['xls'], kind: 'head', matches: ole },
  'application/vnd.ms-powerpoint': { extensions: ['ppt'], kind: 'head', matches: ole },
  'application/vnd.ms-outlook': { extensions: ['msg'], kind: 'head', matches: ole },
  'application/rtf': {
    extensions: ['rtf'],
    aliases: ['text/rtf', 'application/msword'],
    kind: 'head',
    matches: (b) => startsWith(b, ascii('{\\rtf')),
  },
  'application/vnd.oasis.opendocument.text': { extensions: ['odt'], kind: 'head', matches: zip },
  'application/vnd.oasis.opendocument.spreadsheet': {
    extensions: ['ods'],
    kind: 'head',
    matches: zip,
  },
  'application/vnd.oasis.opendocument.presentation': {
    extensions: ['odp'],
    kind: 'head',
    matches: zip,
  },
  'image/bmp': {
    extensions: ['bmp'],
    aliases: ['image/x-ms-bmp'],
    kind: 'head',
    matches: (b) => startsWith(b, ascii('BM')),
  },
  'image/tiff': {
    extensions: ['tif', 'tiff'],
    kind: 'head',
    matches: (b) =>
      startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || startsWith(b, [0x4d, 0x4d, 0x00, 0x2a]),
  },
  'image/heic': {
    extensions: ['heic', 'heif'],
    aliases: ['image/heif'],
    kind: 'head',
    matches: (b) => isoMedia(b, ['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1']),
  },
  'image/avif': {
    extensions: ['avif'],
    kind: 'head',
    matches: (b) => isoMedia(b, ['avif', 'avis', 'mif1']),
  },
  'image/vnd.adobe.photoshop': {
    extensions: ['psd'],
    aliases: ['application/x-photoshop', 'application/photoshop'],
    kind: 'head',
    matches: (b) => startsWith(b, ascii('8BPS')),
  },
  'application/postscript': {
    extensions: ['ai', 'eps'],
    aliases: ['application/illustrator', 'application/pdf'],
    kind: 'head',
    matches: (b) =>
      startsWith(b, ascii('%!PS')) ||
      startsWith(b, ascii('%PDF-')) ||
      startsWith(b, [0xc5, 0xd0, 0xd3, 0xc6]),
  },
  'video/quicktime': {
    extensions: ['mov'],
    kind: 'head',
    matches: (b) =>
      ['ftyp', 'moov', 'mdat', 'wide', 'free'].some((x) => startsWith(b, ascii(x), 4)),
  },
  'video/webm': {
    extensions: ['webm'],
    kind: 'head',
    matches: (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]),
  },
  'audio/mpeg': {
    extensions: ['mp3'],
    aliases: ['audio/mp3'],
    kind: 'head',
    matches: (b) =>
      startsWith(b, ascii('ID3')) || (b.length > 1 && b[0] === 0xff && (b[1]! & 0xe0) === 0xe0),
  },
  'audio/wav': {
    extensions: ['wav'],
    aliases: ['audio/x-wav', 'audio/wave'],
    kind: 'head',
    matches: (b) => startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WAVE'), 8),
  },
  // Voice notes of messaging apps.
  'audio/ogg': {
    extensions: ['ogg', 'oga', 'opus'],
    aliases: ['video/ogg', 'application/ogg', 'audio/opus'],
    kind: 'head',
    matches: (b) => startsWith(b, ascii('OggS')),
  },
  'audio/mp4': {
    extensions: ['m4a'],
    aliases: ['audio/x-m4a'],
    kind: 'head',
    matches: (b) => startsWith(b, ascii('ftyp'), 4),
  },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    extensions: ['docx'],
    kind: 'head',
    matches: zip,
  },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    extensions: ['xlsx'],
    kind: 'head',
    matches: zip,
  },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': {
    extensions: ['pptx'],
    kind: 'head',
    matches: zip,
  },
};

/** Every MIME type this module can verify (the only ones that may appear in an allowlist). */
export const SUPPORTED_MIME_TYPES: readonly string[] = Object.keys(RULES);

/** `Image/PNG; charset=x` -> `image/png`; null when it is not a plausible media type. */
export function normalizeMime(raw: string): string | null {
  const essence = raw.split(';')[0]?.trim().toLowerCase() ?? '';
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(essence) ? essence : null;
}

export function extensionOf(fileName: string): string | null {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0 || dot === fileName.length - 1) return null;
  return fileName.slice(dot + 1).toLowerCase();
}

export function extensionMatchesMime(fileName: string, mime: string): boolean {
  const ext = extensionOf(fileName);
  const rule = RULES[mime];
  return ext !== null && rule !== undefined && rule.extensions.includes(ext);
}

/**
 * The type to store for a declared one. Browsers send nothing (`application/octet-stream`) or another name for the
 * type when the computer has no program for the file, so the extension picks it; the bytes are still checked later.
 * Any other declaration is returned as it is.
 */
export function resolveMime(fileName: string, declared: string): string {
  const ext = extensionOf(fileName);
  if (ext === null || RULES[declared]?.extensions.includes(ext)) return declared;
  for (const [mime, rule] of Object.entries(RULES))
    if (
      rule.extensions.includes(ext) &&
      (declared === 'application/octet-stream' || rule.aliases?.includes(declared))
    )
      return mime;
  return declared;
}

/** Do the bytes look like `mime`? (false for any type this module cannot verify.) */
export function bytesMatchMime(bytes: Uint8Array, mime: string): boolean {
  const rule = RULES[mime];
  return rule !== undefined && bytes.length > 0 && rule.matches(bytes);
}

/** The same answer as `bytesMatchMime` for a body that arrives in pieces; keeps at most `HEAD_BYTES` of it. */
export class MimeCheck {
  private readonly rule: TypeRule | undefined;
  private readonly head = new Uint8Array(HEAD_BYTES);
  private headLength = 0;
  private readonly text = new TextCheck();

  constructor(mime: string) {
    this.rule = RULES[mime];
  }
  push(chunk: Uint8Array): void {
    if (this.headLength < HEAD_BYTES) {
      const part = chunk.subarray(0, HEAD_BYTES - this.headLength);
      this.head.set(part, this.headLength);
      this.headLength += part.length;
    }
    if (this.rule?.kind === 'text') this.text.push(chunk);
  }
  finish(): boolean {
    if (!this.rule || this.headLength === 0) return false;
    if (this.rule.kind === 'text') return this.text.finish();
    return this.rule.matches(this.head.subarray(0, this.headLength));
  }
}

/**
 * A display-safe file name: no path, no control or bidi-override characters, bounded. Falls back to `file`.
 * (The name is metadata only; it never participates in an object key.)
 */
export function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned === '' || cleaned === '.' || cleaned === '..') return 'file';
  if (cleaned.length <= 200) return cleaned;
  const ext = extensionOf(cleaned);
  return ext && ext.length <= 20
    ? `${cleaned.slice(0, 199 - ext.length)}.${ext}`
    : cleaned.slice(0, 200);
}
