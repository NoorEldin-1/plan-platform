import { malformedId } from '../organizations/errors.js';

/** Opaque keyset cursor of the brand and campaign lists: the sort key of the last row plus its id. */
export function encodeKeyCursor(key: string, id: string): string {
  return Buffer.from(JSON.stringify({ k: key, i: id })).toString('base64url');
}

export function decodeKeyCursor(
  cursor: string | undefined,
): { key: string; id: string } | undefined {
  if (!cursor) return undefined;
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      k?: unknown;
      i?: unknown;
    };
    if (typeof v.k !== 'string' || typeof v.i !== 'string') throw new Error('bad');
    return { key: v.k, id: v.i };
  } catch {
    throw malformedId('cursor');
  }
}

export const LIST_DEFAULT_LIMIT = 24;
export const LIST_MAX_LIMIT = 100;
