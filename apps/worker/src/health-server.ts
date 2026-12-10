import { createServer, type Server } from 'node:http';
import type { ReadinessCheck } from './runtime.js';

export interface HealthServerOptions {
  /** Dependency probes for `/ready`. Without any, the server reports ready (liveness-only mode, tests). */
  checks?: () => readonly ReadinessCheck[];
  /** When true `/ready` answers 503 (graceful shutdown in progress). */
  draining?: () => boolean;
}

interface CheckResult {
  name: string;
  status: 'ok' | 'fail';
}

export function createHealthServer(options: HealthServerOptions = {}): Server {
  return createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && path === '/health') return send(200, { status: 'ok' });
    if (req.method === 'GET' && path === '/ready') {
      if (options.draining?.()) return send(503, { status: 'draining', checks: [] });
      const probes = options.checks?.() ?? [];
      void Promise.all(
        probes.map(async (probe): Promise<CheckResult> => {
          try {
            await probe.check();
            return { name: probe.name, status: 'ok' };
          } catch {
            // Never echo the failure: it can carry connection strings.
            return { name: probe.name, status: 'fail' };
          }
        }),
      ).then((checks) => {
        const ok = checks.every((c) => c.status === 'ok');
        send(ok ? 200 : 503, { status: ok ? 'ready' : 'not_ready', checks });
      });
      return;
    }
    return send(404, { error: { code: 'not_found', message: 'Not found' } });
  });
}
