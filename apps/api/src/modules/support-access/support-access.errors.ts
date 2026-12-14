import { HttpException, HttpStatus } from '@nestjs/common';

export const SUPPORT_ACCESS_ERROR = {
  OPERATOR_REQUIRED: 'SUPPORT_OPERATOR_REQUIRED',
  NOT_FOUND: 'SUPPORT_ACCESS_NOT_FOUND',
  ORGANIZATION_NOT_FOUND: 'SUPPORT_ORGANIZATION_NOT_FOUND',
  ALREADY_OPEN: 'SUPPORT_ACCESS_ALREADY_OPEN',
  NOT_PENDING: 'SUPPORT_ACCESS_NOT_PENDING',
  NOT_ACTIVE: 'SUPPORT_ACCESS_NOT_ACTIVE',
  HOURS_EXCEEDED: 'SUPPORT_ACCESS_HOURS_EXCEEDED',
  SCOPE_INVALID: 'SUPPORT_ACCESS_SCOPE_INVALID',
  READ_ONLY: 'SUPPORT_ACCESS_READ_ONLY',
  AUDIT_UNAVAILABLE: 'SUPPORT_ACCESS_AUDIT_UNAVAILABLE',
} as const;

const err = (status: HttpStatus, code: string, message: string, details?: unknown): HttpException =>
  new HttpException({ code, message, ...(details !== undefined ? { details } : {}) }, status);

export const operatorRequired = (): HttpException =>
  err(
    HttpStatus.FORBIDDEN,
    SUPPORT_ACCESS_ERROR.OPERATOR_REQUIRED,
    'Only platform operators can request support access',
  );
export const grantNotFound = (): HttpException =>
  err(HttpStatus.NOT_FOUND, SUPPORT_ACCESS_ERROR.NOT_FOUND, 'Support access grant not found');
export const organizationNotFound = (): HttpException =>
  err(HttpStatus.NOT_FOUND, SUPPORT_ACCESS_ERROR.ORGANIZATION_NOT_FOUND, 'Organization not found');
export const alreadyOpen = (): HttpException =>
  err(
    HttpStatus.CONFLICT,
    SUPPORT_ACCESS_ERROR.ALREADY_OPEN,
    'A support access request for this organization is already open',
  );
export const notPending = (): HttpException =>
  err(
    HttpStatus.CONFLICT,
    SUPPORT_ACCESS_ERROR.NOT_PENDING,
    'This request has already been decided',
  );
export const notActive = (): HttpException =>
  err(HttpStatus.CONFLICT, SUPPORT_ACCESS_ERROR.NOT_ACTIVE, 'This grant is not active');
export const hoursExceeded = (max: number): HttpException =>
  err(
    HttpStatus.UNPROCESSABLE_ENTITY,
    SUPPORT_ACCESS_ERROR.HOURS_EXCEEDED,
    `Support access lasts at most ${max} hours`,
    { maxHours: max },
  );
export const scopeInvalid = (invalid: string[]): HttpException =>
  err(
    HttpStatus.UNPROCESSABLE_ENTITY,
    SUPPORT_ACCESS_ERROR.SCOPE_INVALID,
    'The scope contains permissions support access cannot cover',
    { invalid },
  );
export const readOnly = (): HttpException =>
  err(HttpStatus.FORBIDDEN, SUPPORT_ACCESS_ERROR.READ_ONLY, 'Support access is read-only');

/** The `support_access.use` row could not be written: the request is not served (fail closed, review M-3). */
export const auditUnavailable = (): HttpException =>
  err(
    HttpStatus.SERVICE_UNAVAILABLE,
    SUPPORT_ACCESS_ERROR.AUDIT_UNAVAILABLE,
    'Support access is unavailable while its audit trail cannot be written',
  );
