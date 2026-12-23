import type { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { conflict, unprocessable } from '../organizations/errors.js';

export const CHAT_ERROR = {
  READ_ONLY: 'CHAT_READ_ONLY',
  NAME_TAKEN: 'CHAT_NAME_TAKEN',
  MESSAGE_DELETED: 'CHAT_MESSAGE_DELETED',
  INVALID_BODY: 'CHAT_INVALID_BODY',
  INVALID_PARENT: 'CHAT_INVALID_PARENT',
  INVALID_PEOPLE: 'CHAT_INVALID_PEOPLE',
  FIXED_CHANNEL: 'CHAT_FIXED_CHANNEL',
  LAST_ADMIN: 'CHAT_LAST_ADMIN',
  INVALID_FILES: 'CHAT_INVALID_FILES',
  TOO_MANY_REACTIONS: 'CHAT_TOO_MANY_REACTIONS',
  TOO_MANY_PINS: 'CHAT_TOO_MANY_PINS',
  TOO_MANY_TASKS: 'CHAT_TOO_MANY_TASKS',
} as const;

export const readOnlyChannel = (): ConflictException =>
  conflict(CHAT_ERROR.READ_ONLY, 'This conversation is archived and read-only');
export const nameTaken = (): ConflictException =>
  conflict(CHAT_ERROR.NAME_TAKEN, 'A channel with this name already exists');
export const messageDeleted = (): ConflictException =>
  conflict(CHAT_ERROR.MESSAGE_DELETED, 'The message was deleted');
export const lastAdmin = (): ConflictException =>
  conflict(CHAT_ERROR.LAST_ADMIN, 'The last person who manages a private channel cannot leave it');
export const tooManyReactions = (): ConflictException =>
  conflict(CHAT_ERROR.TOO_MANY_REACTIONS, 'This message has too many different reactions');
export const tooManyPins = (): ConflictException =>
  conflict(CHAT_ERROR.TOO_MANY_PINS, 'Too many messages are pinned here; unpin one first');
export const tooManyTasks = (): ConflictException =>
  conflict(CHAT_ERROR.TOO_MANY_TASKS, 'Too many tasks were already made from this message');
export const invalidFiles = (): UnprocessableEntityException =>
  unprocessable(CHAT_ERROR.INVALID_FILES, 'Attach files you uploaded to this conversation, once');
export const fixedChannel = (): UnprocessableEntityException =>
  unprocessable(CHAT_ERROR.FIXED_CHANNEL, 'This is only possible in a named channel');
export const invalidPeople = (): UnprocessableEntityException =>
  unprocessable(CHAT_ERROR.INVALID_PEOPLE, 'Choose active members of the organization');
export const invalidParent = (): UnprocessableEntityException =>
  unprocessable(CHAT_ERROR.INVALID_PARENT, 'Replies go to an existing top-level message');
export const invalidMessage = (reason: string, message: string): UnprocessableEntityException =>
  unprocessable(CHAT_ERROR.INVALID_BODY, message, { reason });

/** A unique key refused the row, whether the statement was Prisma's (P2002) or raw SQL (SQLSTATE 23505). */
export function isDuplicate(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown; meta?: unknown } | null;
  if (err?.code === 'P2002') return true;
  return /23505/.test(`${String(err?.message ?? '')} ${JSON.stringify(err?.meta ?? '')}`);
}
