import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestApp, type TestApp } from './testing/app.js';
import './testing/provided.js';

const infra = inject('infra');
const auth = { issuer: 'http://127.0.0.1:1', audience: 'plan-api', clockToleranceSeconds: 5 };

const CONTRACT_NAMES = [
  'plan_http_requests_total',
  'plan_http_request_duration_seconds',
  'plan_queue_oldest_job_age_seconds',
  'plan_publishing_jobs_stalled',
  'plan_social_token_failures_total',
  'plan_automation_runs_total',
  'plan_ai_requests_total',
];

describe('GET /metrics', () => {
  let api: TestApp;
  beforeAll(async () => {
    process.env.METRICS_TOKEN = 'metrics-test-token';
    api = await createTestApp(infra, auth);
  });
  afterAll(async () => {
    delete process.env.METRICS_TOKEN;
    await api?.close();
  });

  it('rejects a scrape without credentials and with a wrong token', async () => {
    expect((await api.request('/metrics')).status).toBe(401);
    expect((await api.request('/metrics', { token: 'wrong' })).status).toBe(401);
  });

  it('is not served under the versioned prefix', async () => {
    expect((await api.request('/api/v1/metrics', { token: 'metrics-test-token' })).status).toBe(
      404,
    );
  });

  it('exposes the contract metric names and counts requests by matched route', async () => {
    await api.request('/health');
    await api.request('/health');
    const res = await api.request('/metrics', { token: 'metrics-test-token' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    const text = await res.text();
    for (const name of CONTRACT_NAMES) expect(text).toContain(`# TYPE ${name} `);
    expect(text).toMatch(
      /plan_http_requests_total\{method="GET",route="\/health",status="200"\} 2/,
    );
    expect(text).not.toContain('metrics-test-token');
  });

  it('does not exist when no token is configured', async () => {
    delete process.env.METRICS_TOKEN;
    expect((await api.request('/metrics')).status).toBe(404);
    expect((await api.request('/metrics', { token: 'metrics-test-token' })).status).toBe(404);
    process.env.METRICS_TOKEN = 'metrics-test-token';
  });
});
