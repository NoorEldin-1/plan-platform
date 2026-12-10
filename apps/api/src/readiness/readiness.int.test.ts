import 'reflect-metadata';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestApp, type TestApp } from '../testing/app.js';
import '../testing/provided.js';

const infra = inject('infra');
const auth = { issuer: 'http://127.0.0.1:1', audience: 'plan-api', clockToleranceSeconds: 5 };

interface Report {
  status: string;
  checks: { name: string; status: string }[];
}

const report = async (api: TestApp): Promise<{ status: number; body: Report }> => {
  const res = await api.request('/ready');
  return { status: res.status, body: (await res.json()) as Report };
};

describe('GET /ready without Valkey configured', () => {
  let api: TestApp;
  beforeAll(async () => {
    delete process.env.VALKEY_URL;
    api = await createTestApp(infra, auth);
  });
  afterAll(async () => {
    await api?.close();
  });

  it('checks the database only and answers 200 when it is reachable', async () => {
    expect(await report(api)).toEqual({
      status: 200,
      body: { status: 'ready', checks: [{ name: 'database', status: 'ok' }] },
    });
  });

  it('is public and /health stays a pure liveness probe', async () => {
    expect((await api.request('/health')).status).toBe(200);
  });
});

describe('GET /ready when PostgreSQL is unreachable', () => {
  let api: TestApp;
  beforeAll(async () => {
    delete process.env.VALKEY_URL;
    // Right role and database, nobody listening on the port.
    api = await createTestApp(
      { ...infra, appUrl: 'postgresql://plan_app:app-test-pw@127.0.0.1:1/plan_test' },
      auth,
    );
  });
  afterAll(async () => {
    await api?.close();
  });

  it('answers 503, names the failing check and does not leak the connection details', async () => {
    const res = await api.request('/ready');
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      status: 'not_ready',
      checks: [{ name: 'database', status: 'fail' }],
    });
    expect(text).not.toMatch(/plan_app|app-test-pw|127\.0\.0\.1|ECONNREFUSED/);
  });

  it('keeps answering /health 200: the process is alive, it is only not ready', async () => {
    expect((await api.request('/health')).status).toBe(200);
  });
});

describe('GET /ready with Valkey configured', () => {
  let valkey: StartedTestContainer;
  let api: TestApp;
  beforeAll(async () => {
    valkey = await new GenericContainer('valkey/valkey:8')
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start();
    process.env.VALKEY_URL = `redis://${valkey.getHost()}:${valkey.getMappedPort(6379)}`;
    api = await createTestApp(infra, auth);
  });
  afterAll(async () => {
    delete process.env.VALKEY_URL;
    await api?.close();
    await valkey?.stop().catch(() => undefined);
  });

  it('pings Valkey and answers 200 while both dependencies are up', async () => {
    // The client connects asynchronously after boot: poll the endpoint until it reports (no fixed sleep).
    await expect
      .poll(async () => (await report(api)).status, { timeout: 15_000, interval: 100 })
      .toBe(200);
    expect((await report(api)).body).toEqual({
      status: 'ready',
      checks: [
        { name: 'database', status: 'ok' },
        { name: 'valkey', status: 'ok' },
      ],
    });
  });

  it('answers 503 as soon as Valkey is gone, with the database still reported ok', async () => {
    await valkey.stop();
    await expect
      .poll(async () => (await report(api)).status, { timeout: 15_000, interval: 100 })
      .toBe(503);
    expect((await report(api)).body).toEqual({
      status: 'not_ready',
      checks: [
        { name: 'database', status: 'ok' },
        { name: 'valkey', status: 'fail' },
      ],
    });
  });
});
