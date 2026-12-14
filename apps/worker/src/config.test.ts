import { describe, expect, it } from 'vitest';
import { loadWorkerConfig, WorkerConfigError } from './config.js';

const base = {
  WORKER_DATABASE_URL: 'postgresql://plan_worker:x@localhost:5432/plan',
  VALKEY_URL: 'redis://localhost:6380',
};

describe('loadWorkerConfig', () => {
  it('applies documented defaults', () => {
    expect(loadWorkerConfig(base)).toMatchObject({
      production: false,
      concurrency: 5,
      maxAttempts: 5,
      backoffBaseMs: 2000,
      pollIntervalMs: 1000,
      batchSize: 50,
      leaseSeconds: 120,
      healthPort: 4100,
      queuePrefix: 'plan',
    });
  });

  it('reads the settings from .env.example', () => {
    const c = loadWorkerConfig({
      ...base,
      NODE_ENV: 'production',
      WORKER_CONCURRENCY: '8',
      JOB_MAX_ATTEMPTS: '7',
      JOB_BACKOFF_MS: '500',
      OUTBOX_POLL_INTERVAL_MS: '250',
      WORKER_HEALTH_PORT: '4200',
    });
    expect(c).toMatchObject({
      production: true,
      concurrency: 8,
      maxAttempts: 7,
      backoffBaseMs: 500,
      pollIntervalMs: 250,
      healthPort: 4200,
    });
  });

  it('reads the approval timer settings, with defaults', () => {
    expect(loadWorkerConfig(base)).toMatchObject({
      approvalTimersIntervalMs: 60_000,
      approvalTimersBatchSize: 100,
    });
    expect(
      loadWorkerConfig({
        ...base,
        APPROVAL_TIMERS_INTERVAL_MS: '5000',
        APPROVAL_TIMERS_BATCH_SIZE: '20',
      }),
    ).toMatchObject({ approvalTimersIntervalMs: 5000, approvalTimersBatchSize: 20 });
  });

  it.each([
    [{ APPROVAL_TIMERS_INTERVAL_MS: '10' }, /APPROVAL_TIMERS_INTERVAL_MS/],
    [{ APPROVAL_TIMERS_BATCH_SIZE: '501' }, /APPROVAL_TIMERS_BATCH_SIZE/],
    [{ APPROVAL_TIMERS_BATCH_SIZE: 'lots' }, /APPROVAL_TIMERS_BATCH_SIZE/],
  ])('rejects invalid approval timer settings %j', (override, message) => {
    expect(() => loadWorkerConfig({ ...base, ...override })).toThrowError(message);
  });

  it('reads the daily summary settings, with defaults', () => {
    expect(loadWorkerConfig(base)).toMatchObject({
      dailySummaryIntervalMs: 60_000,
      dailySummaryBatchSize: 50,
    });
    expect(
      loadWorkerConfig({
        ...base,
        DAILY_SUMMARY_INTERVAL_MS: '5000',
        DAILY_SUMMARY_BATCH_SIZE: '7',
      }),
    ).toMatchObject({ dailySummaryIntervalMs: 5000, dailySummaryBatchSize: 7 });
    expect(() => loadWorkerConfig({ ...base, DAILY_SUMMARY_BATCH_SIZE: '501' })).toThrowError(
      /DAILY_SUMMARY_BATCH_SIZE/,
    );
  });

  it('falls back to WORKER_PORT for the health port', () => {
    expect(loadWorkerConfig({ ...base, WORKER_PORT: '4300' }).healthPort).toBe(4300);
  });

  it.each([
    [{ WORKER_DATABASE_URL: undefined }, /WORKER_DATABASE_URL is required/],
    [{ VALKEY_URL: undefined }, /VALKEY_URL is required/],
    [{ VALKEY_URL: 'http://localhost' }, /redis:\/\//],
    [{ VALKEY_URL: 'not a url' }, /redis:\/\//],
    [{ WORKER_CONCURRENCY: '0' }, /WORKER_CONCURRENCY/],
    [{ JOB_MAX_ATTEMPTS: 'many' }, /JOB_MAX_ATTEMPTS/],
    [{ OUTBOX_BATCH_SIZE: '501' }, /OUTBOX_BATCH_SIZE/],
    [{ JOB_BACKOFF_MS: '5000', JOB_BACKOFF_MAX_MS: '1000' }, /JOB_BACKOFF_MAX_MS/],
    [{ QUEUE_PREFIX: 'bad prefix!' }, /QUEUE_PREFIX/],
  ])('rejects invalid settings %j', (override, message) => {
    expect(() => loadWorkerConfig({ ...base, ...override })).toThrowError(message);
    expect(() => loadWorkerConfig({ ...base, ...override })).toThrowError(WorkerConfigError);
  });
});
