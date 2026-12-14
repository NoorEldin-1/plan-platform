import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

/** Stable machine-readable codes of the invitations API (part of the contract). */
export const INVITE_ERROR = {
  NOT_FOUND: 'INVITATION_NOT_FOUND',
  EXPIRED: 'INVITATION_EXPIRED',
  REVOKED: 'INVITATION_REVOKED',
  ALREADY_USED: 'INVITATION_ALREADY_USED',
  EMAIL_MISMATCH: 'INVITATION_EMAIL_MISMATCH',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',
  ALREADY_MEMBER: 'ALREADY_MEMBER',
  PENDING_EXISTS: 'INVITATION_PENDING_EXISTS',
  NOT_PENDING: 'INVITATION_NOT_PENDING',
  ORG_UNAVAILABLE: 'ORGANIZATION_UNAVAILABLE',
  DELEGATION_DENIED: 'DELEGATION_DENIED',
  ROLE_NOT_INVITABLE: 'ROLE_NOT_INVITABLE',
  GUEST_INVITES_DISABLED: 'GUEST_INVITES_DISABLED',
  RESOURCE_NOT_FOUND: 'NOT_FOUND',
  INVALID_ID: 'INVALID_ID',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  RATE_LIMITED: 'RATE_LIMITED',
} as const;

/**
 * One shape for "no such link": unknown, malformed, wrong length. Nothing in the body depends on
 * which of those it was, so the endpoint cannot be used to probe for valid tokens.
 */
export const invitationNotFound = (): NotFoundException =>
  new NotFoundException({
    code: INVITE_ERROR.NOT_FOUND,
    message: 'This invitation link is not valid',
  });

export const invitationExpired = (): GoneException =>
  new GoneException({ code: INVITE_ERROR.EXPIRED, message: 'This invitation has expired' });
export const invitationRevoked = (): GoneException =>
  new GoneException({ code: INVITE_ERROR.REVOKED, message: 'This invitation is no longer valid' });
export const invitationUsed = (): GoneException =>
  new GoneException({
    code: INVITE_ERROR.ALREADY_USED,
    message: 'This invitation was already used',
  });

export const emailMismatch = (): ForbiddenException =>
  new ForbiddenException({
    code: INVITE_ERROR.EMAIL_MISMATCH,
    message: 'This invitation was sent to a different e-mail address',
  });
export const emailNotVerified = (): ForbiddenException =>
  new ForbiddenException({
    code: INVITE_ERROR.EMAIL_NOT_VERIFIED,
    message: 'Verify your e-mail address before accepting an invitation',
  });
export const organizationUnavailable = (): ForbiddenException =>
  new ForbiddenException({
    code: INVITE_ERROR.ORG_UNAVAILABLE,
    message: 'This organization is not available',
  });

export const alreadyMember = (): ConflictException =>
  new ConflictException({
    code: INVITE_ERROR.ALREADY_MEMBER,
    message: 'This person is already a member of the organization',
  });
export const pendingExists = (invitationId: string): ConflictException =>
  new ConflictException({
    code: INVITE_ERROR.PENDING_EXISTS,
    message:
      'A pending invitation already exists for this e-mail address; resend or revoke it first',
    details: { invitationId },
  });
export const notPending = (status: string): ConflictException =>
  new ConflictException({
    code: INVITE_ERROR.NOT_PENDING,
    message: `The invitation is ${status} and cannot be changed this way`,
    details: { status },
  });

export const delegationDenied = (reason: string, missing?: readonly string[]): ForbiddenException =>
  new ForbiddenException({
    code: INVITE_ERROR.DELEGATION_DENIED,
    message: 'You cannot invite someone into a role or scope above your own',
    details: { reason, ...(missing?.length ? { missingPermissions: missing } : {}) },
  });
export const roleNotInvitable = (): UnprocessableEntityException =>
  new UnprocessableEntityException({
    code: INVITE_ERROR.ROLE_NOT_INVITABLE,
    message: 'The owner role is assigned through ownership transfer, not an invitation',
  });

export const guestInvitesDisabled = (): ForbiddenException =>
  new ForbiddenException({
    code: INVITE_ERROR.GUEST_INVITES_DISABLED,
    message: 'This organization does not allow guest or client invitations',
  });

export const resourceNotFound = (what: string): NotFoundException =>
  new NotFoundException({ code: INVITE_ERROR.RESOURCE_NOT_FOUND, message: `${what} not found` });
export const malformedId = (): BadRequestException =>
  new BadRequestException({ code: INVITE_ERROR.INVALID_ID, message: 'Malformed id' });
export const validationFailed = (fields: Record<string, string[]>): UnprocessableEntityException =>
  new UnprocessableEntityException({
    code: INVITE_ERROR.VALIDATION_FAILED,
    message: 'The request is not valid',
    details: { fields },
  });
export const rateLimited = (retryAfterSeconds: number): HttpException =>
  new HttpException(
    {
      code: INVITE_ERROR.RATE_LIMITED,
      message: 'Too many requests',
      details: { retryAfterSeconds },
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );
