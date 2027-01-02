import { ForbiddenException } from '@nestjs/common';
import { conflict, unprocessable } from '../organizations/errors.js';

/** Stable machine-readable codes of the procedures API. */
export const PROCEDURE_ERROR = {
  WEIGHTS_INVALID: 'WEIGHTS_INVALID',
  TEMPLATE_INVALID: 'TEMPLATE_INVALID',
  STAGE_LOCKED: 'STAGE_LOCKED',
  STAGE_NOT_READY: 'STAGE_NOT_READY',
  STAGE_REQUIRED: 'STAGE_REQUIRED',
  STAGE_DONE: 'STAGE_DONE',
  GATE_PENDING: 'GATE_PENDING',
  NO_DRAFT: 'NO_DRAFT',
  INVALID_STATE: 'INVALID_STATE',
  STAGE_NOT_OWNER: 'STAGE_NOT_OWNER',
  SELF_APPROVAL: 'SELF_APPROVAL',
} as const;

/** 422 with the publish-validation errors; weight problems get their own code. */
export function definitionInvalid(errors: string[]) {
  const weights = errors.some((e) => e.startsWith('weights must sum'));
  return unprocessable(
    weights ? PROCEDURE_ERROR.WEIGHTS_INVALID : PROCEDURE_ERROR.TEMPLATE_INVALID,
    weights ? 'Stage weights must add up to 100' : 'The procedure definition is not valid',
    { errors },
  );
}

export const noDraft = () =>
  conflict(PROCEDURE_ERROR.NO_DRAFT, 'There is no draft to publish for this template');

export const stageLocked = (blockedBy: string) =>
  conflict(
    PROCEDURE_ERROR.STAGE_LOCKED,
    `This stage is locked until ${blockedBy} is done or approved`,
    {
      blockedBy,
    },
  );

export const stageNotReady = (missing: string[]) =>
  unprocessable(PROCEDURE_ERROR.STAGE_NOT_READY, 'The stage is not ready to be marked done', {
    missing,
  });

export const stageRequired = (code: string) =>
  unprocessable(
    PROCEDURE_ERROR.STAGE_REQUIRED,
    `${code} is required and cannot be merged or removed`,
    {
      code,
    },
  );

export const stageDone = (code: string) =>
  unprocessable(PROCEDURE_ERROR.STAGE_DONE, `${code} is already done`, { code });

export const invalidState = (message: string, details?: unknown) =>
  conflict(PROCEDURE_ERROR.INVALID_STATE, message, details);

/** 403: whoever finished work in the phase does not decide its gate, whatever their role. */
export const gateSelfApproval = () =>
  new ForbiddenException({
    code: PROCEDURE_ERROR.SELF_APPROVAL,
    message: 'You completed work in this phase, so someone else must decide its gate',
  });

/** 403: only the stage's owner role holder, its assignee or a project manager may work on it. */
export const stageNotOwner = (code: string, ownerRole: string) =>
  new ForbiddenException({
    code: PROCEDURE_ERROR.STAGE_NOT_OWNER,
    message: `Only the ${ownerRole} holder of ${code} or a project manager may work on this stage`,
    details: { code, ownerRole },
  });
