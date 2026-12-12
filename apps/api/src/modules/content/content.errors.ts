import { conflict, unprocessable } from '../organizations/errors.js';
import type { ValidationIssue } from './content.validation.js';

/** Stable machine-readable codes of the content API (part of the contract). */
export const CONTENT_ERROR = {
  INVALID_TRANSITION: 'CONTENT_INVALID_TRANSITION',
  POST_LOCKED: 'CONTENT_POST_LOCKED',
  VALIDATION_BLOCKED: 'CONTENT_VALIDATION_BLOCKED',
  MEDIA_KIND_MISMATCH: 'MEDIA_KIND_MISMATCH',
  ASSET_ARCHIVED: 'MEDIA_ASSET_ARCHIVED',
  ASSET_NOT_IN_BRAND: 'MEDIA_ASSET_NOT_IN_BRAND',
  IDEA_NOT_OPEN: 'CONTENT_IDEA_NOT_OPEN',
  VERSION_STALE: 'CONTENT_VERSION_STALE',
} as const;

export const invalidTransition = (from: string, to: string) =>
  conflict(CONTENT_ERROR.INVALID_TRANSITION, `A ${from} post cannot become ${to}`, { from, to });

export const postLocked = (status: string) =>
  conflict(CONTENT_ERROR.POST_LOCKED, `A ${status} post cannot be edited`, { status });

export const validationBlocked = (issues: ValidationIssue[]) =>
  unprocessable(CONTENT_ERROR.VALIDATION_BLOCKED, 'The post is not valid for its target channels', {
    issues,
  });

export const mediaKindMismatch = (expected: string, got: string) =>
  unprocessable(
    CONTENT_ERROR.MEDIA_KIND_MISMATCH,
    `This asset holds ${expected} files; the upload is ${got}`,
    { expected, got },
  );

export const assetArchived = () => conflict(CONTENT_ERROR.ASSET_ARCHIVED, 'The asset is archived');
export const assetNotInBrand = () =>
  unprocessable(CONTENT_ERROR.ASSET_NOT_IN_BRAND, 'Media must belong to the post brand', {
    field: 'media',
  });
export const ideaNotOpen = (status: string) =>
  conflict(CONTENT_ERROR.IDEA_NOT_OPEN, `The idea is ${status}`, { status });
