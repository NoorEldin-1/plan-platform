import { malformedId } from './errors.js';

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

interface Keyset {
  c: string;
  i: string;
}

export function encodeCursor(row: { createdAt: Date; id: string }): string {
  return Buffer.from(
    JSON.stringify({ c: row.createdAt.toISOString(), i: row.id } satisfies Keyset),
  ).toString('base64url');
}

export function decodeCursor(
  cursor: string | undefined,
): { createdAt: Date; id: string } | undefined {
  if (!cursor) return undefined;
  try {
    const k = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Keyset;
    const createdAt = new Date(k.c);
    if (Number.isNaN(createdAt.getTime()) || typeof k.i !== 'string') throw new Error('bad');
    return { createdAt, id: k.i };
  } catch {
    throw malformedId('cursor');
  }
}

/** Prisma `where` fragment that continues after the cursor in (createdAt, id) ascending order. */
export function afterCursor(cursor: { createdAt: Date; id: string } | undefined): object {
  return cursor
    ? {
        OR: [
          { createdAt: { gt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { gt: cursor.id } },
        ],
      }
    : {};
}

export const ORDER = [{ createdAt: 'asc' as const }, { id: 'asc' as const }];

/** Fetch `limit + 1` rows, then call this to cut the page and derive the next cursor. */
export function toPage<T extends { createdAt: Date; id: string }>(
  rows: T[],
  limit: number,
): Page<T> {
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return { items, nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
}
