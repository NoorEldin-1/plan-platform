import { BadRequestException } from '@nestjs/common';

interface Keyset {
  c: string;
  i: string;
}

export interface CursorPosition {
  createdAt: Date;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const invalidCursor = (): BadRequestException =>
  new BadRequestException({ code: 'INVALID_CURSOR', message: 'Malformed cursor' });

/** Opaque keyset cursor over (created_at, id), newest first. */
export function encodeCursor(row: CursorPosition): string {
  return Buffer.from(
    JSON.stringify({ c: row.createdAt.toISOString(), i: row.id } satisfies Keyset),
  ).toString('base64url');
}

export function decodeCursor(cursor: string): CursorPosition {
  try {
    const k = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<Keyset>;
    const createdAt = new Date(String(k.c));
    if (Number.isNaN(createdAt.getTime()) || typeof k.i !== 'string' || !UUID.test(k.i))
      throw new Error('bad');
    return { createdAt, id: k.i.toLowerCase() };
  } catch {
    throw invalidCursor();
  }
}
