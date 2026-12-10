import { randomUUID } from 'node:crypto';

export const CORRELATION_HEADER = 'x-correlation-id';

/** Only well-formed client-supplied ids are echoed (they end up in logs and responses). */
const VALID_ID = /^[A-Za-z0-9._-]{1,128}$/;

export interface CorrelatedRequest {
  headers: Record<string, string | string[] | undefined>;
  correlationId?: string;
}

export function resolveCorrelationId(incoming: string | string[] | undefined): string {
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
  return candidate !== undefined && VALID_ID.test(candidate) ? candidate : randomUUID();
}

/** Express-style middleware: assigns `req.correlationId` and echoes it in the response. */
export function correlationMiddleware(
  req: CorrelatedRequest,
  res: { setHeader(name: string, value: string): void },
  next: () => void,
): void {
  const id = resolveCorrelationId(req.headers[CORRELATION_HEADER]);
  req.correlationId = id;
  res.setHeader(CORRELATION_HEADER, id);
  next();
}
