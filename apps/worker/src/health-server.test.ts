import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHealthServer } from './health-server.js';

describe('worker health server (no probes)', () => {
  const server = createHealthServer();
  let base = '';

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('GET /health returns ok', async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('GET /ready is 200 when there is nothing to probe', async () => {
    const res = await fetch(`${base}/ready`);
    expect(res.status).toBe(200);
    expect((await res.json()) as { status: string }).toMatchObject({ status: 'ready' });
  });

  it('returns 404 for unknown routes', async () => {
    expect((await fetch(`${base}/nope`)).status).toBe(404);
  });
});

describe('worker /ready reflects its dependencies', () => {
  const state = { db: true, valkey: true, draining: false };
  const server = createHealthServer({
    checks: () => [
      {
        name: 'database',
        check: () =>
          state.db
            ? Promise.resolve()
            : Promise.reject(new Error('postgres://user:secret@host/db refused')),
      },
      {
        name: 'valkey',
        check: () => (state.valkey ? Promise.resolve() : Promise.reject(new Error('ECONNREFUSED'))),
      },
    ],
    draining: () => state.draining,
  });
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });
  const ready = async () => {
    const res = await fetch(`${base}/ready`);
    return {
      status: res.status,
      body: (await res.json()) as { status: string; checks: { name: string; status: string }[] },
    };
  };

  it('200 when database and valkey answer', async () => {
    expect(await ready()).toEqual({
      status: 200,
      body: {
        status: 'ready',
        checks: [
          { name: 'database', status: 'ok' },
          { name: 'valkey', status: 'ok' },
        ],
      },
    });
  });

  it('503 naming the failing dependency, without leaking the error text', async () => {
    state.db = false;
    const r = await ready();
    expect(r.status).toBe(503);
    expect(r.body.checks).toEqual([
      { name: 'database', status: 'fail' },
      { name: 'valkey', status: 'ok' },
    ]);
    expect(JSON.stringify(r.body)).not.toContain('secret');
    state.db = true;
    state.valkey = false;
    expect((await ready()).body.checks[1]).toEqual({ name: 'valkey', status: 'fail' });
    state.valkey = true;
  });

  it('503 while draining, but /health stays 200 (liveness is not readiness)', async () => {
    state.draining = true;
    expect((await ready()).status).toBe(503);
    expect((await fetch(`${base}/health`)).status).toBe(200);
    state.draining = false;
    expect((await ready()).status).toBe(200);
  });
});

describe('worker /ready with an optional dependency (virus scanner)', () => {
  let scannerUp = false;
  const server = createHealthServer({
    checks: () => [
      { name: 'database', check: () => Promise.resolve() },
      {
        name: 'virus-scanner',
        optional: true,
        check: () => (scannerUp ? Promise.resolve() : Promise.reject(new Error('ECONNREFUSED'))),
      },
    ],
  });
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('stays ready while ClamAV is down, and reports it', async () => {
    const down = await fetch(`${base}/ready`);
    expect(down.status).toBe(200);
    expect(await down.json()).toEqual({
      status: 'ready',
      checks: [
        { name: 'database', status: 'ok' },
        { name: 'virus-scanner', status: 'fail', optional: true },
      ],
    });
    scannerUp = true;
    expect((await fetch(`${base}/ready`)).status).toBe(200);
  });
});
