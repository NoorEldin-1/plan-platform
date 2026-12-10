import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { HealthController } from './health.controller.js';
import type { ReadinessProbe } from './readiness/readiness.js';

const probe = (name: string, fail = false): ReadinessProbe => ({
  name,
  check: () => (fail ? Promise.reject(new Error('down')) : Promise.resolve()),
});
const make = (...probes: ReadinessProbe[]) => new HealthController(probes);

describe('HealthController', () => {
  beforeAll(() => Logger.overrideLogger(false)); // a failing probe logs a warning; keep the test output clean

  it('GET /health returns ok without touching any dependency', () => {
    const check = vi.fn();
    expect(new HealthController([{ name: 'database', check }]).health()).toEqual({ status: 'ok' });
    expect(check).not.toHaveBeenCalled();
  });

  it('GET /ready answers 200 (no status override) and lists the checks when everything is up', async () => {
    const status = vi.fn();
    const result = await make(probe('database'), probe('valkey')).ready({ status });
    expect(result).toEqual({
      status: 'ready',
      checks: [
        { name: 'database', status: 'ok' },
        { name: 'valkey', status: 'ok' },
      ],
    });
    expect(status).not.toHaveBeenCalled();
  });

  it('GET /ready answers 503 and names the failing dependency when one is down', async () => {
    const status = vi.fn();
    const result = await make(probe('database'), probe('valkey', true)).ready({ status });
    expect(status).toHaveBeenCalledWith(503);
    expect(result.status).toBe('not_ready');
    expect(result.checks).toContainEqual({ name: 'valkey', status: 'fail' });
  });

  it('is registered as a Nest controller with injectable metadata', () => {
    expect(Reflect.getMetadata('path', HealthController.prototype.health)).toBe('health');
    expect(Reflect.getMetadata('path', HealthController.prototype.ready)).toBe('ready');
  });
});
