import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

/** Stable machine-readable codes for authentication/organization failures (part of the API contract). */
export const AUTH_ERROR = {
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  PROVIDER_UNAVAILABLE: 'IDENTITY_PROVIDER_UNAVAILABLE',
  IDENTITY_INCOMPLETE: 'IDENTITY_INCOMPLETE',
  ORG_REQUIRED: 'ORGANIZATION_REQUIRED',
  ORG_INVALID: 'ORGANIZATION_INVALID',
  NOT_A_MEMBER: 'NOT_A_MEMBER',
  MEMBERSHIP_SUSPENDED: 'MEMBERSHIP_SUSPENDED',
  ORG_UNAVAILABLE: 'ORGANIZATION_UNAVAILABLE',
} as const;

export type AuthErrorCode = (typeof AUTH_ERROR)[keyof typeof AUTH_ERROR];

export const unauthenticated = (message = 'Authentication required'): UnauthorizedException =>
  new UnauthorizedException({ code: AUTH_ERROR.UNAUTHENTICATED, message });

export const providerUnavailable = (): ServiceUnavailableException =>
  new ServiceUnavailableException({
    code: AUTH_ERROR.PROVIDER_UNAVAILABLE,
    message: 'The identity provider is temporarily unavailable',
  });

export const identityIncomplete = (): ForbiddenException =>
  new ForbiddenException({
    code: AUTH_ERROR.IDENTITY_INCOMPLETE,
    message: 'The identity token does not carry the claims Plane needs (email)',
  });

export const orgRequired = (): BadRequestException =>
  new BadRequestException({
    code: AUTH_ERROR.ORG_REQUIRED,
    message: 'The X-Org-Id header is required for this route',
  });

export const orgInvalid = (): BadRequestException =>
  new BadRequestException({
    code: AUTH_ERROR.ORG_INVALID,
    message: 'X-Org-Id must be a single organization UUID',
  });

/** Same answer for "no such organization" and "not your organization": no existence oracle. */
export const notAMember = (): ForbiddenException =>
  new ForbiddenException({
    code: AUTH_ERROR.NOT_A_MEMBER,
    message: 'You are not a member of this organization',
  });

export const membershipSuspended = (): ForbiddenException =>
  new ForbiddenException({
    code: AUTH_ERROR.MEMBERSHIP_SUSPENDED,
    message: 'Your membership in this organization is suspended',
  });

export const organizationUnavailable = (): ForbiddenException =>
  new ForbiddenException({
    code: AUTH_ERROR.ORG_UNAVAILABLE,
    message: 'This organization is not available',
  });
