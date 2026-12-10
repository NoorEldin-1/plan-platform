import { randomBytes, randomUUID } from 'node:crypto';

/** Short unique suffix so fixtures never collide, even on a reused database. */
export const uniq = (): string => randomBytes(5).toString('hex');

export const newId = (): string => randomUUID();
