import { describe, expect, it, vi } from 'vitest';
import { runReadiness, type ReadinessProbe } from './readiness.js';
import { createReadinessProbes } from './readiness.module.js';

const logger = { warn: vi.fn() };
const ok = (name: string): ReadinessProbe => ({ name, check: () => Promise.resolve() });
const failing = (name: string, message = 'boom'): ReadinessProbe => ({
  name,
  check: () => Promise.reject(new Error(message)),
});

describe('runReadiness', () => {
  it('is ready when every probe answers', async () => {
    expect(await runReadiness([ok('database'), ok('valkey')], logger)).toEqual({
      status: 'ready',
      checks: [
        { name: 'database', status: 'ok' },
        { name: 'valkey', status: 'ok' },
      ],
    });
  });

  it('is not ready as soon as one probe fails, and says which', async () => {
    const report = await runReadiness([ok('database'), failing('valkey')], logger);
    expect(report.status).toBe('not_ready');
    expect(report.checks).toEqual([
      { name: 'database', status: 'ok' },
      { name: 'valkey', status: 'fail' },
    ]);
  });

  it('never leaks the failure reason (it may hold connection strings) but logs it', async () => {
    const warn = vi.fn();
    const report = await runReadiness(
      [failing('database', 'connect ECONNREFUSED postgresql://plan_app:secret@db:5432/plan')],
      { warn },
    );
    expect(JSON.stringify(report)).not.toMatch(/secret|ECONNREFUSED/);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'));
  });

  it('treats a probe that never answers as failed instead of hanging the endpoint', async () => {
    const hung: ReadinessProbe = {
      name: 'database',
      check: () => new Promise<void>(() => undefined),
    };
    const report = await runReadiness([hung, ok('valkey')], logger, 20);
    expect(report.status).toBe('not_ready');
    expect(report.checks).toEqual([
      { name: 'database', status: 'fail' },
      { name: 'valkey', status: 'ok' },
    ]);
  });

  it('runs the probes concurrently (the slowest one decides the latency)', async () => {
    const slow = (name: string): ReadinessProbe => ({
      name,
      check: () => new Promise<void>((resolve) => setTimeout(resolve, 80)),
    });
    const started = Date.now();
    await runReadiness([slow('a'), slow('b'), slow('c')], logger);
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('a readiness check with no probes is ready (nothing to wait for)', async () => {
    expect(await runReadiness([], logger)).toEqual({ status: 'ready', checks: [] });
  });
});

describe('createReadinessProbes', () => {
  const queryRaw = vi.fn();
  const db = { $queryRaw: queryRaw } as never;

  it('always checks the database with a real query', async () => {
    queryRaw.mockResolvedValueOnce([{ '?column?': 1 }]);
    const probes = createReadinessProbes(db, null);
    expect(probes.map((p) => p.name)).toEqual(['database']);
    await expect(probes[0]?.check()).resolves.toBeUndefined();
    expect(queryRaw).toHaveBeenCalledTimes(1);
    queryRaw.mockRejectedValueOnce(new Error('down'));
    await expect(probes[0]?.check()).rejects.toThrow('down');
  });

  it('adds a Valkey PING only when a client is configured', async () => {
    const ping = vi.fn().mockResolvedValue('PONG');
    const probes = createReadinessProbes(db, { ping } as never);
    expect(probes.map((p) => p.name)).toEqual(['database', 'valkey']);
    await expect(probes[1]?.check()).resolves.toBeUndefined();
    expect(ping).toHaveBeenCalledTimes(1);
  });

  it('a Valkey that answers anything but PONG, or errors, fails the check', async () => {
    const ping = vi
      .fn()
      .mockResolvedValueOnce('LOADING')
      .mockRejectedValueOnce(new Error('closed'));
    const probe = createReadinessProbes(db, { ping } as never)[1];
    await expect(probe?.check()).rejects.toThrow(/unexpected PING reply/);
    await expect(probe?.check()).rejects.toThrow('closed');
  });
});
