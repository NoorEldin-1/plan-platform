import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

/** Stable machine-readable codes of the organization & access API (part of the contract). */
export const ORG_ERROR = {
  INVALID_ID: 'INVALID_ID',
  NOT_FOUND: 'NOT_FOUND',
  FORBIDDEN: 'FORBIDDEN',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  STALE_VERSION: 'STALE_VERSION',
  LAST_OWNER: 'LAST_OWNER',
  OWNER_PROTECTED: 'OWNER_PROTECTED',
  SYSTEM_ROLE_IMMUTABLE: 'SYSTEM_ROLE_IMMUTABLE',
  ROLE_IN_USE: 'ROLE_IN_USE',
  DELEGATION_DENIED: 'DELEGATION_DENIED',
  GRANT_EXISTS: 'GRANT_EXISTS',
  INVALID_STATE: 'INVALID_STATE',
  CANNOT_TARGET_SELF: 'CANNOT_TARGET_SELF',
  NOT_EMPTY: 'NOT_EMPTY',
  OWNS_PROJECTS: 'OWNS_PROJECTS',
  UNKNOWN_PERMISSION: 'UNKNOWN_PERMISSION',
  SUCCESSOR_INVALID: 'SUCCESSOR_INVALID',
  CYCLE: 'DEPARTMENT_CYCLE',
  REFERENCE_INVALID: 'REFERENCE_INVALID',
} as const;

export const malformedId = (what = 'id'): BadRequestException =>
  new BadRequestException({ code: ORG_ERROR.INVALID_ID, message: `Malformed ${what}` });

/** Used for "does not exist" AND "belongs to another organization": no existence oracle. */
export const notFound = (what: string): NotFoundException =>
  new NotFoundException({ code: ORG_ERROR.NOT_FOUND, message: `${what} not found` });

export const forbidden = (message = 'Access denied'): ForbiddenException =>
  new ForbiddenException({ code: ORG_ERROR.FORBIDDEN, message });

export const delegationDenied = (
  reason: string,
  message: string,
  missing?: readonly string[],
): ForbiddenException =>
  new ForbiddenException({
    code: ORG_ERROR.DELEGATION_DENIED,
    message,
    details: { reason, ...(missing?.length ? { missingPermissions: missing } : {}) },
  });

export const conflict = (code: string, message: string, details?: unknown): ConflictException =>
  new ConflictException({ code, message, ...(details !== undefined ? { details } : {}) });

export const staleVersion = (what: string): ConflictException =>
  conflict(ORG_ERROR.STALE_VERSION, `${what} was changed by someone else; reload and retry`);

export const lastOwner = (): ConflictException =>
  conflict(ORG_ERROR.LAST_OWNER, 'The last active owner cannot be removed, suspended or demoted');

export const unprocessable = (
  code: string,
  message: string,
  details?: unknown,
): UnprocessableEntityException =>
  new UnprocessableEntityException({
    code,
    message,
    ...(details !== undefined ? { details } : {}),
  });

export const ownerProtected = (): ForbiddenException =>
  new ForbiddenException({
    code: ORG_ERROR.OWNER_PROTECTED,
    message: 'Only an owner can change another owner',
  });
