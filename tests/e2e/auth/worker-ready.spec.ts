import { expect } from '@playwright/test';
import { test } from '../fixtures';

/**
 * The full stack is up (carry-over of Phase 2): the worker's /ready endpoint answers 200 only when it can reach every
 * dependency it needs, including the object store (SeaweedFS S3) and the virus scanner (ClamAV). Both are probed live on
 * each call, so a green answer here means the file pipeline (upload -> scan -> release) has what it needs.
 */
const WORKER = `http://localhost:${process.env.WORKER_HEALTH_PORT ?? '4100'}`;
const API = process.env.API_URL ?? 'http://localhost:4000';

test.describe('Worker readiness on the full stack', () => {
  test('/ready is 200 with database, valkey, object-store and virus-scanner all ok', async () => {
    const res = await fetch(`${WORKER}/ready`, { signal: AbortSignal.timeout(10_000) });
    const body = (await res.json()) as {
      status: string;
      checks: { name: string; status: string }[];
    };
    expect(res.status, JSON.stringify(body)).toBe(200);
    expect(body.status).toBe('ready');
    expect(Object.fromEntries(body.checks.map((c) => [c.name, c.status]))).toEqual({
      database: 'ok',
      valkey: 'ok',
      'object-store': 'ok',
      'virus-scanner': 'ok',
    });
  });

  test('/health is live, unknown paths are 404, and no connection detail is ever echoed', async () => {
    expect((await fetch(`${WORKER}/health`)).status).toBe(200);
    expect((await fetch(`${WORKER}/nope`)).status).toBe(404);
    const text = await (await fetch(`${WORKER}/ready`)).text();
    expect(text).not.toMatch(/postgresql:|redis:|password|secret/i);
  });

  test('the API is ready too (database and valkey)', async () => {
    const res = await fetch(`${API}/ready`, { signal: AbortSignal.timeout(10_000) });
    expect(res.status).toBe(200);
  });
});
