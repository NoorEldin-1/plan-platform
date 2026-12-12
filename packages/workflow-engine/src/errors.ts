/** Stable machine-readable codes of engine rule violations. The API maps them to HTTP statuses. */
export const ENGINE_ERROR = {
  REQUEST_NOT_PENDING: 'REQUEST_NOT_PENDING',
  STALE_REVISION: 'STALE_REVISION',
  STEP_NOT_ACTIVE: 'STEP_NOT_ACTIVE',
  NOT_ASSIGNED: 'NOT_ASSIGNED',
  ALREADY_DECIDED: 'ALREADY_DECIDED',
  REASON_REQUIRED: 'REASON_REQUIRED',
  SELF_APPROVAL: 'SELF_APPROVAL',
  INACTIVE_MEMBER: 'INACTIVE_MEMBER',
  DELEGATION_INVALID: 'DELEGATION_INVALID',
  INVALID_TEMPLATE: 'INVALID_TEMPLATE',
} as const;
export type EngineErrorCode = (typeof ENGINE_ERROR)[keyof typeof ENGINE_ERROR];

export class EngineError extends Error {
  constructor(
    readonly code: EngineErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'EngineError';
  }
}
