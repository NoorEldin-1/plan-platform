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
  matches(bytes: Uint8Array): boolean;
}

const startsWith = (b: Uint8Array, sig: readonly number[], offset = 0): boolean =>
  b.length >= offset + sig.length && sig.every((v, i) => b[offset + i] === v);
const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

/** Valid UTF-8 without NUL / binary control characters (tab, CR, LF, FF allowed). */
function isPlainText(bytes: Uint8Array): boolean {
  let s: string;
  try {
    s = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/.test(s);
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
    matches: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  },
  'image/jpeg': { extensions: ['jpg', 'jpeg'], matches: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  'image/gif': {
    extensions: ['gif'],
    matches: (b) => startsWith(b, ascii('GIF87a')) || startsWith(b, ascii('GIF89a')),
  },
  'image/webp': {
    extensions: ['webp'],
    matches: (b) => startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WEBP'), 8),
  },
  'application/pdf': {
    extensions: ['pdf'],
    matches: (b) => {
      const head = new TextDecoder('latin1').decode(b.subarray(0, 1024));
      return head.includes('%PDF-');
    },
  },
  'video/mp4': { extensions: ['mp4', 'm4v'], matches: (b) => startsWith(b, ascii('ftyp'), 4) },
  'text/plain': {
    extensions: ['txt', 'md', 'markdown', 'log'],
    aliases: ['text/markdown', 'text/x-markdown', 'text/x-log'],
    matches: isPlainText,
  },
  'text/csv': {
    extensions: ['csv'],
    aliases: ['application/vnd.ms-excel', 'application/csv', 'text/plain'],
    matches: isPlainText,
  },
  'application/json': {
    extensions: ['json'],
    aliases: ['text/json', 'text/plain'],
    matches: isPlainText,
  },
  'application/zip': {
    extensions: ['zip'],
    aliases: ['application/x-zip-compressed', 'application/x-zip'],
    matches: zip,
  },
  'application/vnd.rar': {
    extensions: ['rar'],
    aliases: ['application/x-rar-compressed', 'application/x-rar', 'application/x-compressed'],
    matches: (b) => startsWith(b, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]),
  },
  'application/x-7z-compressed': {
    extensions: ['7z'],
    aliases: ['application/x-compressed'],
    matches: (b) => startsWith(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]),
  },
  'application/msword': { extensions: ['doc'], matches: ole },
  'application/vnd.ms-excel': { extensions: ['xls'], matches: ole },
  'application/vnd.ms-powerpoint': { extensions: ['ppt'], matches: ole },
  'application/vnd.ms-outlook': { extensions: ['msg'], matches: ole },
  'application/rtf': {
    extensions: ['rtf'],
    aliases: ['text/rtf', 'application/msword'],
    matches: (b) => startsWith(b, ascii('{\\rtf')),
  },
  'application/vnd.oasis.opendocument.text': { extensions: ['odt'], matches: zip },
  'application/vnd.oasis.opendocument.spreadsheet': { extensions: ['ods'], matches: zip },
  'application/vnd.oasis.opendocument.presentation': { extensions: ['odp'], matches: zip },
  'image/bmp': {
    extensions: ['bmp'],
    aliases: ['image/x-ms-bmp'],
    matches: (b) => startsWith(b, ascii('BM')),
  },
  'image/tiff': {
    extensions: ['tif', 'tiff'],
    matches: (b) =>
      startsWith(b, [0x49, 0x49, 0x2a, 0x00]) || startsWith(b, [0x4d, 0x4d, 0x00, 0x2a]),
  },
  'image/heic': {
    extensions: ['heic', 'heif'],
    aliases: ['image/heif'],
    matches: (b) => isoMedia(b, ['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1']),
  },
  'image/avif': { extensions: ['avif'], matches: (b) => isoMedia(b, ['avif', 'avis', 'mif1']) },
  'image/vnd.adobe.photoshop': {
    extensions: ['psd'],
    aliases: ['application/x-photoshop', 'application/photoshop'],
    matches: (b) => startsWith(b, ascii('8BPS')),
  },
  'application/postscript': {
    extensions: ['ai', 'eps'],
    aliases: ['application/illustrator', 'application/pdf'],
    matches: (b) =>
      startsWith(b, ascii('%!PS')) ||
      startsWith(b, ascii('%PDF-')) ||
      startsWith(b, [0xc5, 0xd0, 0xd3, 0xc6]),
  },
  'video/quicktime': {
    extensions: ['mov'],
    matches: (b) =>
      ['ftyp', 'moov', 'mdat', 'wide', 'free'].some((x) => startsWith(b, ascii(x), 4)),
  },
  'video/webm': {
    extensions: ['webm'],
    matches: (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]),
  },
  'audio/mpeg': {
    extensions: ['mp3'],
    aliases: ['audio/mp3'],
    matches: (b) =>
      startsWith(b, ascii('ID3')) || (b.length > 1 && b[0] === 0xff && (b[1]! & 0xe0) === 0xe0),
  },
  'audio/wav': {
    extensions: ['wav'],
    aliases: ['audio/x-wav', 'audio/wave'],
    matches: (b) => startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WAVE'), 8),
  },
  // Voice notes of messaging apps.
  'audio/ogg': {
    extensions: ['ogg', 'oga', 'opus'],
    aliases: ['video/ogg', 'application/ogg', 'audio/opus'],
    matches: (b) => startsWith(b, ascii('OggS')),
  },
  'audio/mp4': {
    extensions: ['m4a'],
    aliases: ['audio/x-m4a'],
    matches: (b) => startsWith(b, ascii('ftyp'), 4),
  },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    extensions: ['docx'],
    matches: zip,
  },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': {
    extensions: ['xlsx'],
    matches: zip,
  },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': {
    extensions: ['pptx'],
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
