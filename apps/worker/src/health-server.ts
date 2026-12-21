import { createServer, type Server } from 'node:http';
import { authorizeMetrics } from '@plan/observability';
import type { ReadinessCheck } from './runtime.js';

export interface HealthServerOptions {
  /** Dependency probes for `/ready`. Without any, the server reports ready (liveness-only mode, tests). */
  checks?: () => readonly ReadinessCheck[];
  /** When true `/ready` answers 503 (graceful shutdown in progress). */
  draining?: () => boolean;
  /**
   * Prometheus exposition on `GET /metrics`, protected by a bearer token (this port is internal, but never open).
   * Without a token the endpoint does not exist (404).
   */
  metrics?: { token: string | undefined; render: () => Promise<string> };
}

interface CheckResult {
  name: string;
  status: 'ok' | 'fail';
  /** An optional dependency: reported, but its failure does not make the worker unready. */
  optional?: true;
}

export function createHealthServer(options: HealthServerOptions = {}): Server {
  return createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && path === '/health') return send(200, { status: 'ok' });
    if (req.method === 'GET' && path === '/metrics' && options.metrics) {
      const access = authorizeMetrics(req.headers.authorization, options.metrics.token);
      if (access === 'denied')
        return send(401, { error: { code: 'unauthorized', message: 'Unauthorized' } });
      if (access === 'ok') {
        options.metrics.render().then(
          (body) => {
            res.writeHead(200, {
              'content-type': 'text/plain; version=0.0.4; charset=utf-8',
              'cache-control': 'no-store',
            });
            res.end(body);
          },
          () => send(500, { error: { code: 'metrics_failed', message: 'Metrics unavailable' } }),
        );
        return;
      }
    }
    if (req.method === 'GET' && path === '/ready') {
      if (options.draining?.()) return send(503, { status: 'draining', checks: [] });
      const probes = options.checks?.() ?? [];
      void Promise.all(
        probes.map(async (probe): Promise<CheckResult> => {
          try {
            await probe.check();
            return {
              name: probe.name,
              status: 'ok',
              ...(probe.optional ? { optional: true } : {}),
            };
          } catch {
            // Never echo the failure: it can carry connection strings.
            return {
              name: probe.name,
              status: 'fail',
              ...(probe.optional ? { optional: true } : {}),
            };
          }
        }),
      ).then((checks) => {
        const ok = checks.every((c) => c.status === 'ok' || c.optional);
        send(ok ? 200 : 503, { status: ok ? 'ready' : 'not_ready', checks });
      });
      return;
    }
    return send(404, { error: { code: 'not_found', message: 'Not found' } });
  });
}
