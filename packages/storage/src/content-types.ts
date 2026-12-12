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
  'text/plain': { extensions: ['txt', 'md', 'log'], matches: isPlainText },
  'text/csv': { extensions: ['csv'], matches: isPlainText },
  'application/zip': { extensions: ['zip'], matches: zip },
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
