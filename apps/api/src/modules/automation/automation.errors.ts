import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { conflict, unprocessable } from '../organizations/errors.js';

/** Machine-readable codes of the automation API (part of the contract). */
export const AUTOMATION_ERROR = {
  FEATURE_DISABLED: 'FEATURE_DISABLED',
  INVALID_DEFINITION: 'AUTOMATION_INVALID_DEFINITION',
  NOT_PUBLISHED: 'AUTOMATION_NOT_PUBLISHED',
  ARCHIVED: 'AUTOMATION_ARCHIVED',
  RUN_NOT_REPLAYABLE: 'AUTOMATION_RUN_NOT_REPLAYABLE',
  SECRETS_UNAVAILABLE: 'AUTOMATION_SECRETS_UNAVAILABLE',
  HOOK_DISABLED: 'AUTOMATION_HOOK_DISABLED',
} as const;

/** Step / run error codes recorded on runs (sanitized: never internals). */
export const RUN_ERROR = {
  LOOP_DETECTED: 'LOOP_DETECTED',
  DEPTH_EXCEEDED: 'DEPTH_EXCEEDED',
  RATE_LIMITED: 'RATE_LIMITED',
  INTAKE_CAPPED: 'INTAKE_CAPPED',
  FEATURE_DISABLED: 'FEATURE_DISABLED',
  WORKFLOW_DISABLED: 'WORKFLOW_DISABLED',
  CONDITIONS_NOT_MET: 'CONDITIONS_NOT_MET',
  IDENTITY_REVOKED: 'IDENTITY_REVOKED',
  ACTION_DENIED: 'ACTION_DENIED',
  ACTION_INPUT_INVALID: 'ACTION_INPUT_INVALID',
  UNSUPPORTED_ACTION: 'UNSUPPORTED_ACTION',
  TIMEOUT: 'TIMEOUT',
  ACTION_FAILED: 'ACTION_FAILED',
  DEFINITION_INVALID: 'DEFINITION_INVALID',
} as const;

/** A disabled feature hides its routes entirely. */
export const featureDisabled = (): NotFoundException =>
  new NotFoundException({
    code: AUTOMATION_ERROR.FEATURE_DISABLED,
    message: 'This feature is not enabled for the organization',
  });

export interface DefinitionIssue {
  path: string;
  message: string;
}

export const invalidDefinition = (issues: DefinitionIssue[]) =>
  unprocessable(AUTOMATION_ERROR.INVALID_DEFINITION, 'The workflow definition is not valid', {
    issues,
  });

export const notPublished = () =>
  conflict(AUTOMATION_ERROR.NOT_PUBLISHED, 'Publish the workflow before enabling it');

export const archived = () => conflict(AUTOMATION_ERROR.ARCHIVED, 'The workflow is archived');

export const runNotReplayable = (status: string) =>
  conflict(
    AUTOMATION_ERROR.RUN_NOT_REPLAYABLE,
    'Only failed, blocked or cancelled runs can be replayed',
    {
      status,
    },
  );

export const secretsUnavailable = (): ServiceUnavailableException =>
  new ServiceUnavailableException({
    code: AUTOMATION_ERROR.SECRETS_UNAVAILABLE,
    message: 'Automation secret storage is not configured',
  });
