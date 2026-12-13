import { HttpException } from '@nestjs/common';
import { RUN_ERROR } from '../automation.errors.js';
import { OutboundError } from '../outbound/http-client.js';

/** An error an action raises on purpose, with a message that is safe to show. */
export class ActionError extends Error {
  override readonly name = 'ActionError';
  constructor(
    readonly code: string,
    message: string,
    readonly options: { retryable?: boolean; denied?: boolean } = {},
  ) {
    super(message);
  }
}

export interface StepError {
  code: string;
  /** Safe for any reader of the run history: no stack, no SQL, no secrets, no internal hostnames. */
  message: string;
  retryable: boolean;
  /** The run identity was refused (authorization / scope): never retried. */
  denied: boolean;
}

const MAX_MESSAGE = 300;
const CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

function clean(message: string): string {
  return message
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[address]')
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, MAX_MESSAGE);
}

/**
 * Turns anything an action threw into a sanitized step error. API errors (HttpException) keep their public code and
 * message (those are written for end users); 401/403/404 mean the run identity may not do this (denied); other 4xx
 * are permanent; 429 / 5xx and unknown errors are transient (retried) and their details are NEVER recorded.
 */
export function toStepError(e: unknown): StepError {
  if (e instanceof ActionError)
    return {
      code: e.code,
      message: clean(e.message),
      retryable: e.options.retryable === true,
      denied: e.options.denied === true,
    };
  if (e instanceof OutboundError)
    return { code: e.code, message: clean(e.message), retryable: e.retryable, denied: false };
  if (e instanceof HttpException) {
    const status = e.getStatus();
    const body = e.getResponse() as { code?: unknown; message?: unknown } | string;
    const code =
      typeof body === 'object' && typeof body.code === 'string' && CODE.test(body.code)
        ? body.code
        : `HTTP_${status}`;
    const message =
      typeof body === 'object' && typeof body.message === 'string'
        ? body.message
        : 'The action was refused';
    const denied = status === 401 || status === 403 || status === 404;
    const retryable = status === 429 || status >= 500;
    return { code, message: clean(message), retryable, denied };
  }
  if (e instanceof Error && e.name === 'TimeoutError')
    return {
      code: RUN_ERROR.TIMEOUT,
      message: 'The step ran out of time',
      retryable: true,
      denied: false,
    };
  return {
    code: RUN_ERROR.ACTION_FAILED,
    message: 'The action failed unexpectedly',
    retryable: true,
    denied: false,
  };
}
