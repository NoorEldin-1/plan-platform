import { conflict, unprocessable } from '../organizations/errors.js';

/** Stable machine-readable codes of the client portal API (part of the contract). */
export const PORTAL_ERROR = {
  NOT_A_CLIENT: 'NOT_A_CLIENT',
  ALREADY_GRANTED: 'ALREADY_GRANTED',
  GRANT_NOT_ACTIVE: 'GRANT_NOT_ACTIVE',
  SHARE_NOT_ACTIVE: 'SHARE_NOT_ACTIVE',
  NOT_SHARED: 'NOT_SHARED',
  NO_VERSION: 'DELIVERABLE_HAS_NO_VERSION',
  REVISION_UNKNOWN: 'REVISION_UNKNOWN',
  NO_RECIPIENTS: 'NO_CLIENT_RECIPIENTS',
  CLIENT_ROLE_MISSING: 'CLIENT_ROLE_MISSING',
  TEMPLATE_UNAVAILABLE: 'CLIENT_TEMPLATE_UNAVAILABLE',
} as const;

export const notAClient = () =>
  unprocessable(
    PORTAL_ERROR.NOT_A_CLIENT,
    'Only a client account (a member who holds nothing but the client role) can get portal access',
  );
export const alreadyGranted = () =>
  conflict(PORTAL_ERROR.ALREADY_GRANTED, 'This client already has access to the project');
export const grantNotActive = () =>
  conflict(PORTAL_ERROR.GRANT_NOT_ACTIVE, 'This access was already revoked');
export const shareNotActive = () =>
  conflict(PORTAL_ERROR.SHARE_NOT_ACTIVE, 'This item is no longer shared');
export const notShared = () =>
  unprocessable(PORTAL_ERROR.NOT_SHARED, 'Share the deliverable with clients first');
export const noVersion = () =>
  unprocessable(
    PORTAL_ERROR.NO_VERSION,
    'Upload a version of the deliverable before sharing it with clients',
  );
export const revisionUnknown = () =>
  unprocessable(PORTAL_ERROR.REVISION_UNKNOWN, 'The deliverable has no such version');
export const clientRoleMissing = () =>
  unprocessable(PORTAL_ERROR.CLIENT_ROLE_MISSING, 'The organization has no client role');
export const templateUnavailable = () =>
  conflict(
    PORTAL_ERROR.TEMPLATE_UNAVAILABLE,
    'The client approval template was archived; restore it or create a new one',
  );
export const noRecipients = () =>
  unprocessable(
    PORTAL_ERROR.NO_RECIPIENTS,
    'No client with access to this project can decide on this deliverable',
  );
