import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  ConflictException,
  HttpException,
  Logger,
} from '@nestjs/common';
import { type CorrelatedRequest, resolveCorrelationId } from './correlation.js';

/** Consistent error body for every failure: `{ error: { code, message, details?, correlationId } }`. */
export interface ErrorBody {
  error: { code: string; message: string; details?: unknown; correlationId: string };
}

const DEFAULT_CODES: Record<number, string> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  422: 'UNPROCESSABLE_ENTITY',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
};

interface HttpResponseLike {
  status(code: number): HttpResponseLike;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
}

/**
 * Unique-index violations that lose a check-then-insert race are conflicts, not server errors. Known constraints get
 * their domain code; any other unique violation is a generic `CONFLICT`.
 */
const UNIQUE_CONFLICT_CODES: readonly (readonly [
  constraint: string,
  code: string,
  message: string,
])[] = [
  [
    'brands_organization_id_lower_name_key',
    'BRAND_NAME_TAKEN',
    'A brand with this name already exists',
  ],
];

/** True for a Prisma `P2002` or a raw PostgreSQL `23505`; returns the text to search for the constraint name. */
export function uniqueViolationText(exception: unknown): string | null {
  if (typeof exception !== 'object' || exception === null) return null;
  const e = exception as { code?: unknown; cause?: { code?: unknown } };
  if (e.code !== 'P2002' && e.code !== '23505' && e.cause?.code !== '23505') return null;
  const parts: string[] = [];
  const seen = new Set<unknown>();
  const walk = (v: unknown, depth: number): void => {
    if (depth > 5 || seen.has(v)) return;
    if (typeof v === 'string') parts.push(v);
    else if (typeof v === 'object' && v !== null) {
      seen.add(v);
      for (const k of ['message', 'constraint', 'target', 'meta', 'cause', 'driverAdapterError']) {
        walk((v as Record<string, unknown>)[k], depth + 1);
      }
    }
  };
  walk(exception, 0);
  return parts.join(' ');
}

export function uniqueConflict(exception: unknown): ConflictException | null {
  const text = uniqueViolationText(exception);
  if (text === null) return null;
  const known = UNIQUE_CONFLICT_CODES.find(([constraint]) => text.includes(constraint));
  return new ConflictException({
    code: known?.[1] ?? 'CONFLICT',
    message: known?.[2] ?? 'The change conflicts with an existing record',
  });
}

/** Turns an exception into `{ status, body }`. Pure: unit-tested without HTTP. */
export function toErrorResponse(
  exception: unknown,
  correlationId: string,
): { status: number; body: ErrorBody } {
  const conflict = uniqueConflict(exception);
  if (conflict) return toErrorResponse(conflict, correlationId);
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const response = exception.getResponse();
    let code = DEFAULT_CODES[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'ERROR');
    let message = exception.message;
    let details: unknown;
    if (typeof response === 'object' && response !== null) {
      const r = response as { code?: unknown; message?: unknown; details?: unknown };
      if (typeof r.code === 'string') code = r.code;
      if (typeof r.message === 'string') message = r.message;
      else if (Array.isArray(r.message)) details = r.message; // class-validator style
      if (r.details !== undefined) details = r.details;
    }
    // Server-side failures never expose their internals.
    if (status >= 500 && status !== 503) message = 'Internal server error';
    return {
      status,
      body: {
        error: { code, message, ...(details !== undefined ? { details } : {}), correlationId },
      },
    };
  }
  return {
    status: 500,
    body: { error: { code: 'INTERNAL_ERROR', message: 'Internal server error', correlationId } },
  };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<CorrelatedRequest>();
    const res = http.getResponse<HttpResponseLike>();
    const correlationId = req.correlationId ?? resolveCorrelationId(undefined);
    const { status, body } = toErrorResponse(exception, correlationId);

    if (status >= 500) {
      const err = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(`${correlationId} ${err.message}`, err.stack);
    }
    if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
    res.setHeader('x-correlation-id', correlationId);
    res.status(status).json(body);
  }
}
