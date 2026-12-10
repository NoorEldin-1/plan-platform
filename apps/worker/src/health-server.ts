import { createServer, type Server } from 'node:http';

export function createHealthServer(): Server {
  return createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'GET' && path === '/health') return send(200, { status: 'ok' });
    if (req.method === 'GET' && path === '/ready') {
      // Stub checks; real queue/db checks arrive with later tasks.
      return send(200, { status: 'ready', checks: [{ name: 'queue', status: 'ok' }] });
    }
    return send(404, { error: { code: 'not_found', message: 'Not found' } });
  });
}
