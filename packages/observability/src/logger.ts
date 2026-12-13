import { trace } from '@opentelemetry/api';
import { pino, type DestinationStream, type Logger as PinoLogger } from 'pino';
import { currentCorrelationId } from './correlation.js';
import { REDACT_PATHS, redactText, redactValue } from './redact.js';

export type { PinoLogger };

export interface LoggerOptions {
  service: string;
  level?: string;
  /** Defaults to stdout. Tests pass a collecting stream. */
  destination?: DestinationStream;
}

/** The active trace/span ids (when a telemetry exporter is configured) so logs join traces. */
export function traceFields(): { traceId?: string; spanId?: string } {
  const ctx = trace.getActiveSpan()?.spanContext();
  return ctx ? { traceId: ctx.traceId, spanId: ctx.spanId } : {};
}

/** Fields every log line gets from the current async context (correlation id, trace id). */
export function contextFields(): Record<string, string> {
  const correlationId = currentCorrelationId();
  return { ...(correlationId ? { correlationId } : {}), ...traceFields() };
}

/**
 * JSON logs: ISO time, `level` label, `message` key, the service name, the correlation id of the request/job in
 * scope, the trace id, and redaction of tokens/secrets/authorization/cookies both by path and by key name.
 */
export function createLogger(options: LoggerOptions): PinoLogger {
  return pino(
    {
      level: options.level ?? process.env.LOG_LEVEL ?? 'info',
      messageKey: 'message',
      base: { service: options.service },
      timestamp: () => `,"time":"${new Date().toISOString()}"`,
      formatters: {
        level: (label) => ({ level: label }),
        log: (object) => redactValue(object) as Record<string, unknown>,
      },
      mixin: contextFields,
      hooks: {
        // Free-text messages can carry credentials too (provider errors, URLs).
        logMethod(args, method) {
          return method.apply(
            this,
            args.map((a) => (typeof a === 'string' ? redactText(a) : a)) as typeof args,
          );
        },
      },
      redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' },
    },
    options.destination,
  );
}
