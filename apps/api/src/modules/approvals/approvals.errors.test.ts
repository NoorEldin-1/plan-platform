import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ENGINE_ERROR, EngineError, type EngineErrorCode } from '@plan/workflow-engine';
import { describe, expect, it } from 'vitest';
import {
  APPROVAL_ERROR,
  DENIED_ENGINE_CODES,
  delegateIneligible,
  delegationWindow,
  duplicateSubmission,
  fromEngineError,
  refused,
  resourceNotFound,
  staleRevision,
  stepNotFound,
  templateAmbiguous,
  templateArchived,
  templateKeyTaken,
  templateNotFound,
  templateTypeMismatch,
} from './approvals.errors.js';

const statusOf = (e: { getStatus(): number }) => e.getStatus();
const bodyOf = (e: { getResponse(): unknown }) =>
  e.getResponse() as { code: string; details?: unknown };

describe('fromEngineError', () => {
  const expected: Record<EngineErrorCode, number> = {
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

  it.each(Object.entries(expected))('%s maps to HTTP %i and keeps its code', (code, status) => {
    const http = fromEngineError(new EngineError(code as EngineErrorCode, 'm', { k: 1 }));
    expect(statusOf(http)).toBe(status);
    expect(bodyOf(http)).toMatchObject({ code, details: { k: 1 } });
  });

  it('covers every engine code', () => {
    expect(Object.keys(expected).sort()).toEqual(Object.values(ENGINE_ERROR).sort());
  });

  it('uses the right exception classes', () => {
    expect(fromEngineError(new EngineError('NOT_ASSIGNED', 'm'))).toBeInstanceOf(
      ForbiddenException,
    );
    expect(fromEngineError(new EngineError('REASON_REQUIRED', 'm'))).toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(fromEngineError(new EngineError('ALREADY_DECIDED', 'm'))).toBeInstanceOf(
      ConflictException,
    );
  });

  it('only authorization-shaped codes are audited as denied', () => {
    expect([...DENIED_ENGINE_CODES].sort()).toEqual(
      ['DELEGATION_INVALID', 'INACTIVE_MEMBER', 'NOT_ASSIGNED', 'SELF_APPROVAL'].sort(),
    );
  });
});

describe('error constructors', () => {
  it.each([
    [templateNotFound(), 404, APPROVAL_ERROR.TEMPLATE_NOT_FOUND],
    [resourceNotFound(), 404, APPROVAL_ERROR.RESOURCE_NOT_FOUND],
    [stepNotFound(), 404, APPROVAL_ERROR.STEP_NOT_FOUND],
    [templateArchived(), 422, APPROVAL_ERROR.TEMPLATE_ARCHIVED],
    [templateAmbiguous(['a', 'b']), 422, APPROVAL_ERROR.TEMPLATE_AMBIGUOUS],
    [templateTypeMismatch('x', 'y'), 422, APPROVAL_ERROR.TEMPLATE_TYPE_MISMATCH],
    [duplicateSubmission('r', 'pending'), 409, APPROVAL_ERROR.DUPLICATE_SUBMISSION],
    [staleRevision({ live: 2 }), 409, APPROVAL_ERROR.STALE_REVISION],
    [refused('no'), 403, APPROVAL_ERROR.SUBMISSION_REFUSED],
    [templateKeyTaken(), 409, APPROVAL_ERROR.TEMPLATE_KEY_TAKEN],
    [delegateIneligible('no'), 422, APPROVAL_ERROR.DELEGATE_INELIGIBLE],
    [delegationWindow('no'), 422, APPROVAL_ERROR.DELEGATION_WINDOW],
  ])('%#: status %i, code %s', (error, status, code) => {
    expect(statusOf(error)).toBe(status);
    expect(bodyOf(error).code).toBe(code);
  });

  it('carries details where useful', () => {
    expect(bodyOf(templateAmbiguous(['a', 'b'])).details).toEqual({ templateKeys: ['a', 'b'] });
    expect(bodyOf(duplicateSubmission('r', 'approved')).details).toEqual({
      requestId: 'r',
      status: 'approved',
    });
    expect(bodyOf(staleRevision({ live: 2 })).details).toEqual({ live: 2 });
  });
});
