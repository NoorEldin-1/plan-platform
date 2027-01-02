import { HttpException } from '@nestjs/common';
import { isAiError, InvalidRedactionPatternError } from '@plan/ai-sdk';
import { unprocessable } from '../organizations/errors.js';

/** Machine-readable codes added by the AI gateway API (part of the contract). */
export const AI_ERROR = {
  UNAVAILABLE: 'AI_UNAVAILABLE',
  BUDGET_EXCEEDED: 'AI_BUDGET_EXCEEDED',
  DAILY_CAP: 'AI_DAILY_CAP',
  POLICY_DENIED: 'AI_POLICY_DENIED',
  FEATURE_DISABLED: 'FEATURE_DISABLED',
  POLICY_INVALID: 'AI_POLICY_INVALID',
  REDACTION_PATTERN_INVALID: 'AI_REDACTION_PATTERN_INVALID',
} as const;

/**
 * Turns a gateway error into the HTTP error of the API contract: `AiUnavailableError` -> 503 `AI_UNAVAILABLE`,
 * `AiBudgetExceededError` -> 429 `AI_BUDGET_EXCEEDED`, `AiPolicyDeniedError` -> 403 `AI_POLICY_DENIED`,
 * `AiFeatureDisabledError` -> 404 `FEATURE_DISABLED`. Anything else is returned unchanged.
 */
export function toHttpError(error: unknown): unknown {
  if (!isAiError(error)) return error;
  return new HttpException(
    {
      code: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {}),
    },
    error.httpStatus,
  );
}

export const policyInvalid = (message: string, details?: Record<string, unknown>) =>
  unprocessable(AI_ERROR.POLICY_INVALID, message, details);

export const patternInvalid = (index: number, error: InvalidRedactionPatternError) =>
  unprocessable(AI_ERROR.REDACTION_PATTERN_INVALID, error.message, {
    field: `redaction.customPatterns.${index}.pattern`,
  });
