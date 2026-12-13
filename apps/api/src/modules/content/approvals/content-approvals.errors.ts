import { conflict, unprocessable } from '../../organizations/errors.js';

/** Stable machine-readable codes of content approvals (part of the contract). */
export const CONTENT_APPROVAL_ERROR = {
  NOT_IN_REVIEW: 'CONTENT_APPROVAL_NOT_IN_REVIEW',
  NOT_SUBMITTER: 'CONTENT_APPROVAL_NOT_SUBMITTER',
  ROUTE_MISMATCH: 'CONTENT_APPROVAL_ROUTE_MISMATCH',
  NO_CHANGES: 'CONTENT_APPROVAL_NO_CHANGES',
  NO_BRAND_APPROVER: 'CONTENT_APPROVAL_NO_BRAND_APPROVER',
  NO_CLIENT_APPROVER: 'CONTENT_APPROVAL_NO_CLIENT_APPROVER',
  VERSION_MISMATCH: 'CONTENT_APPROVAL_VERSION_MISMATCH',
  TEMPLATE_INVALID: 'CONTENT_APPROVAL_TEMPLATE_INVALID',
  APPROVER_INVALID: 'CONTENT_APPROVAL_APPROVER_INVALID',
} as const;

export const notInReview = (status: string) =>
  conflict(
    CONTENT_APPROVAL_ERROR.NOT_IN_REVIEW,
    'Only a post that was submitted for review has a frozen version to approve',
    { status },
  );

export const notSubmitter = () =>
  conflict(
    CONTENT_APPROVAL_ERROR.NOT_SUBMITTER,
    'Only the member who froze this version can submit it for approval',
  );

export const routeMismatch = (expected: string, got: string) =>
  unprocessable(
    CONTENT_APPROVAL_ERROR.ROUTE_MISMATCH,
    'The brand approval route for this content is another template',
    { expected, got },
  );

export const noChanges = () =>
  conflict(
    CONTENT_APPROVAL_ERROR.NO_CHANGES,
    'This revision was already reviewed; change the content before submitting it again',
  );

export const noBrandApprover = () =>
  unprocessable(
    CONTENT_APPROVAL_ERROR.NO_BRAND_APPROVER,
    'The brand requires brand approval but none of its approvers is active',
  );

export const noClientApprover = () =>
  unprocessable(
    CONTENT_APPROVAL_ERROR.NO_CLIENT_APPROVER,
    'The brand requires client approval but no client recipient can approve',
  );

export const versionMismatch = (details?: unknown) =>
  conflict(
    CONTENT_APPROVAL_ERROR.VERSION_MISMATCH,
    'The approval does not match the frozen version of this post',
    details,
  );

export const templateInvalid = (key: string) =>
  unprocessable(
    CONTENT_APPROVAL_ERROR.TEMPLATE_INVALID,
    'The approval template must be an active template for content posts',
    { templateKey: key },
  );

export const approverInvalid = (field: string, ids: string[]) =>
  unprocessable(CONTENT_APPROVAL_ERROR.APPROVER_INVALID, 'Some approvers cannot be used', {
    field,
    ids,
  });
