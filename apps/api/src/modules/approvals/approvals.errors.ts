import {
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ENGINE_ERROR, EngineError, type EngineErrorCode } from '@plan/workflow-engine';

/** Stable machine-readable codes of the approval API (part of the contract). */
export const APPROVAL_ERROR = {
  ...ENGINE_ERROR,
  TEMPLATE_NOT_FOUND: 'TEMPLATE_NOT_FOUND',
  TEMPLATE_ARCHIVED: 'TEMPLATE_ARCHIVED',
  TEMPLATE_AMBIGUOUS: 'TEMPLATE_AMBIGUOUS',
  TEMPLATE_KEY_TAKEN: 'TEMPLATE_KEY_TAKEN',
  TEMPLATE_TYPE_MISMATCH: 'TEMPLATE_TYPE_MISMATCH',
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',
  DUPLICATE_SUBMISSION: 'DUPLICATE_SUBMISSION',
  STEP_NOT_FOUND: 'STEP_NOT_FOUND',
  DELEGATE_INELIGIBLE: 'DELEGATE_INELIGIBLE',
  DELEGATION_WINDOW: 'DELEGATION_WINDOW',
  DELEGATION_REVOKED: 'DELEGATION_REVOKED',
  SUBMISSION_REFUSED: 'SUBMISSION_REFUSED',
} as const;

const STATUS_BY_ENGINE_CODE: Record<EngineErrorCode, number> = {
  REQUEST_NOT_PENDING: 409,
  STALE_REVISION: 409,
  STEP_NOT_ACTIVE: 409,
  ALREADY_DECIDED: 409,
  NOT_ASSIGNED: 403,
  SELF_APPROVAL: 403,
  INACTIVE_MEMBER: 403,
  DELEGATION_INVALID: 403,
  REASON_REQUIRED: 422,
  INVALID_TEMPLATE: 422,
};

/** Engine codes that are authorization-shaped: they are audited as denied attempts. */
export const DENIED_ENGINE_CODES: ReadonlySet<EngineErrorCode> = new Set([
  ENGINE_ERROR.NOT_ASSIGNED,
  ENGINE_ERROR.SELF_APPROVAL,
  ENGINE_ERROR.INACTIVE_MEMBER,
  ENGINE_ERROR.DELEGATION_INVALID,
]);

function body(code: string, message: string, details?: unknown) {
  return { code, message, ...(details !== undefined ? { details } : {}) };
}

/** Maps a rule violation of the engine to its HTTP form (status table above). */
export function fromEngineError(error: EngineError): HttpException {
  const status = STATUS_BY_ENGINE_CODE[error.code];
  const payload = body(error.code, error.message, error.details);
  if (status === 403) return new ForbiddenException(payload);
  if (status === 422) return new UnprocessableEntityException(payload);
  return new ConflictException(payload);
}

export const templateNotFound = (): NotFoundException =>
  new NotFoundException(body(APPROVAL_ERROR.TEMPLATE_NOT_FOUND, 'Approval template not found'));

export const resourceNotFound = (): NotFoundException =>
  new NotFoundException(
    body(APPROVAL_ERROR.RESOURCE_NOT_FOUND, 'The resource to approve does not exist'),
  );

export const stepNotFound = (): NotFoundException =>
  new NotFoundException(body(APPROVAL_ERROR.STEP_NOT_FOUND, 'Approval step not found'));

export const templateArchived = (): UnprocessableEntityException =>
  new UnprocessableEntityException(
    body(APPROVAL_ERROR.TEMPLATE_ARCHIVED, 'The approval template is archived'),
  );

export const templateAmbiguous = (keys: string[]): UnprocessableEntityException =>
  new UnprocessableEntityException(
    body(
      APPROVAL_ERROR.TEMPLATE_AMBIGUOUS,
      'Several templates serve this resource type; name one with templateKey',
      { templateKeys: keys },
    ),
  );

export const templateTypeMismatch = (expected: string, got: string): UnprocessableEntityException =>
  new UnprocessableEntityException(
    body(APPROVAL_ERROR.TEMPLATE_TYPE_MISMATCH, 'The template serves another resource type', {
      expected,
      got,
    }),
  );

export const duplicateSubmission = (requestId: string, status: string): ConflictException =>
  new ConflictException(
    body(APPROVAL_ERROR.DUPLICATE_SUBMISSION, 'This revision was already submitted for approval', {
      requestId,
      status,
    }),
  );

export const staleRevision = (details: Record<string, unknown>): ConflictException =>
  new ConflictException(
    body(
      APPROVAL_ERROR.STALE_REVISION,
      'The revision is not the current one; approvals for superseded revisions cannot release work',
      details,
    ),
  );

export const refused = (message: string, details?: unknown): ForbiddenException =>
  new ForbiddenException(body(APPROVAL_ERROR.SUBMISSION_REFUSED, message, details));

export const templateKeyTaken = (): ConflictException =>
  new ConflictException(
    body(APPROVAL_ERROR.TEMPLATE_KEY_TAKEN, 'A template with this key already exists'),
  );

export const delegateIneligible = (message: string): UnprocessableEntityException =>
  new UnprocessableEntityException(body(APPROVAL_ERROR.DELEGATE_INELIGIBLE, message));

export const delegationWindow = (message: string): UnprocessableEntityException =>
  new UnprocessableEntityException(body(APPROVAL_ERROR.DELEGATION_WINDOW, message));
