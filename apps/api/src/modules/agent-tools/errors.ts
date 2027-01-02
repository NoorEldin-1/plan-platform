import { HttpException } from '@nestjs/common';
import { FEATURE_DISABLED_CODE } from '@plan/types';
import type { ToolErrorCode, ToolResult } from './tool.types.js';

/** A tool failure the caller (model or MCP client) can act on. */
export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
  ) {
    super(message);
  }
}

const BY_STATUS: Record<number, ToolErrorCode> = {
  400: 'VALIDATION',
  401: 'FORBIDDEN',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  410: 'CONFLICT',
  412: 'CONFLICT',
  422: 'VALIDATION',
  423: 'CONFLICT',
  429: 'RATE_LIMITED',
  // A dependency the route needs is not configured or down (e.g. file storage): the UI shows the same 503.
  503: 'UNAVAILABLE',
};

/**
 * Maps what a service threw to a tool error. The services throw the same HTTP exceptions the controllers answer
 * with, so the codes match what the UI would see. Anything else (a bug, the database down) is NOT mapped: it is
 * rethrown so it surfaces as a server error instead of a misleading "validation" answer.
 */
export function toToolFailure(error: unknown): Extract<ToolResult, { ok: false }> {
  if (error instanceof ToolError) return { ok: false, code: error.code, message: error.message };
  if (error instanceof HttpException) {
    const status = error.getStatus();
    const body = error.getResponse() as
      string | { code?: string; message?: string | string[]; details?: unknown };
    const code = typeof body === 'object' && body ? body.code : undefined;
    const mapped: ToolErrorCode | undefined =
      code === FEATURE_DISABLED_CODE
        ? 'FEATURE_DISABLED'
        : code === 'MFA_REQUIRED'
          ? 'MFA_REQUIRED'
          : BY_STATUS[status];
    if (mapped) {
      let message =
        typeof body === 'string' ? body : [body.message ?? error.message].flat().join('; ');
      const fields =
        typeof body === 'object' ? (body.details as { fields?: unknown })?.fields : undefined;
      if (fields && typeof fields === 'object') message += ` ${JSON.stringify(fields)}`;
      return { ok: false, code: mapped, message };
    }
  }
  throw error;
}
