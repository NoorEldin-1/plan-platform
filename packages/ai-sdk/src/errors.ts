/**
 * Errors of the AI gateway. Each carries a stable machine-readable `code` and the HTTP status an API maps it to, so
 * callers never parse messages. Messages never contain prompts, outputs or secrets.
 */
export abstract class AiError extends Error {
  abstract readonly code: string;
  abstract readonly httpStatus: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = new.target.name;
    this.details = details;
  }
}

export type AiUnavailableReason =
  | 'not_configured'
  | 'provider_not_configured'
  | 'circuit_open'
  | 'timeout'
  | 'server_error'
  | 'rate_limited'
  | 'malformed_response'
  | 'network_error'
  | 'rejected';

/** The model provider cannot answer right now (HTTP 503 `AI_UNAVAILABLE`). Callers degrade gracefully. */
export class AiUnavailableError extends AiError {
  readonly code = 'AI_UNAVAILABLE';
  readonly httpStatus = 503;
  readonly reason: AiUnavailableReason;
  readonly retryAfterSeconds: number | undefined;

  constructor(reason: AiUnavailableReason, retryAfterSeconds?: number) {
    super('AI assistance is temporarily unavailable', { reason });
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** The tenant's monthly AI budget would be exceeded (HTTP 429 `AI_BUDGET_EXCEEDED`). */
export class AiBudgetExceededError extends AiError {
  readonly code = 'AI_BUDGET_EXCEEDED';
  readonly httpStatus = 429;
  readonly budget: 'tokens' | 'cost';

  constructor(budget: 'tokens' | 'cost') {
    super('The monthly AI budget of this organization is exhausted', { budget });
    this.budget = budget;
  }
}

export type AiPolicyDeniedReason =
  | 'provider_not_allowed'
  | 'external_providers_disabled'
  | 'model_not_allowed'
  | 'model_not_available'
  | 'embeddings_not_supported';

/** The tenant policy (or the `ai.external_providers` flag) forbids this provider / model (HTTP 403 `AI_POLICY_DENIED`). */
export class AiPolicyDeniedError extends AiError {
  readonly code = 'AI_POLICY_DENIED';
  readonly httpStatus = 403;
  readonly reason: AiPolicyDeniedReason;

  constructor(reason: AiPolicyDeniedReason) {
    super('The AI policy of this organization does not permit this request', { reason });
    this.reason = reason;
  }
}

/** The `ai` feature is switched off for the tenant (HTTP 404 `FEATURE_DISABLED`). */
export class AiFeatureDisabledError extends AiError {
  readonly code = 'FEATURE_DISABLED';
  readonly httpStatus = 404;

  constructor() {
    super('This feature is not enabled for the organization', { feature: 'ai' });
  }
}

export type ProviderFailure =
  'timeout' | 'server_error' | 'rate_limited' | 'malformed_response' | 'network_error' | 'rejected';

/** Raised by providers; the gateway turns it into {@link AiUnavailableError}. */
export class AiProviderError extends Error {
  readonly failure: ProviderFailure;
  readonly retryAfterSeconds: number | undefined;

  constructor(failure: ProviderFailure, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'AiProviderError';
    this.failure = failure;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function isAiError(value: unknown): value is AiError {
  return value instanceof AiError;
}
