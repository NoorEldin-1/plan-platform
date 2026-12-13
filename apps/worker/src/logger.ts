import { contextFields, redactText, redactValue } from '@plan/observability';

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/** Structured one-line JSON logs. Callers pass identifiers (event id, tenant, correlation id), never payloads. */
export function createLogger(
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Logger {
  const emit = (level: string, message: string, fields: Record<string, unknown> = {}): void =>
    write(
      JSON.stringify({
        level,
        time: new Date().toISOString(),
        service: 'plan-worker',
        message: redactText(message),
        ...contextFields(),
        ...(redactValue(fields) as Record<string, unknown>),
      }),
    );
  return {
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
  };
}

export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** Short, single-line, bounded error text for logs and `outbox_events.last_error`. */
export function describeError(error: unknown, max = 500): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  // Truncate BEFORE redacting so a huge body is never scanned in full; the cut lies beyond the final slice.
  const bounded = text.slice(0, max * 2 + 64);
  return redactText(bounded.replace(/\s+/g, ' ').trim()).slice(0, max);
}
