import {
  runWithCorrelation,
  type CorrelatedRequestLike,
  type PinoLogger,
} from '@plan/observability';

interface LoggedRequest extends CorrelatedRequestLike {
  method: string;
  baseUrl?: string;
  route?: { path?: unknown } | undefined;
}

/**
 * Binds the request's correlation id to the async context (so every log line written while serving it, including
 * the ones from services, carries it) and writes one completion line per request. The line holds the matched route
 * template and never the raw url or headers (query strings and cookies can carry credentials).
 */
export function requestLogMiddleware(logger: PinoLogger) {
  return (
    req: LoggedRequest,
    res: { statusCode: number; once(event: 'finish', cb: () => void): unknown },
    next: () => void,
  ): void => {
    const start = process.hrtime.bigint();
    res.once('finish', () => {
      const route =
        typeof req.route?.path === 'string' ? `${req.baseUrl ?? ''}${req.route.path}` : 'unmatched';
      runWithCorrelation(req.correlationId, () =>
        logger.info(
          {
            method: req.method,
            route,
            status: res.statusCode,
            durationMs: Number(process.hrtime.bigint() - start) / 1e6,
          },
          'request completed',
        ),
      );
    });
    runWithCorrelation(req.correlationId, next);
  };
}
