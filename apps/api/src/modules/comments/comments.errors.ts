import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { ORG_ERROR, conflict, unprocessable } from '../organizations/errors.js';

/** Machine-readable codes added by the comments API (part of the contract). */
export const COMMENT_ERROR = {
  INVALID_BODY: 'COMMENT_INVALID_BODY',
  DELETED: 'COMMENT_DELETED',
  INVALID_PARENT: 'COMMENT_INVALID_PARENT',
} as const;

export const invalidBody = (reason: string, message: string): UnprocessableEntityException =>
  unprocessable(COMMENT_ERROR.INVALID_BODY, message, { reason });

export const commentDeleted = (): ConflictException =>
  conflict(COMMENT_ERROR.DELETED, 'The comment was deleted');

export const invalidParent = (): UnprocessableEntityException =>
  unprocessable(
    COMMENT_ERROR.INVALID_PARENT,
    'Replies must target an existing top-level comment of the same resource',
  );

export { ORG_ERROR };
