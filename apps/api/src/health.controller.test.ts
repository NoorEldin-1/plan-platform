import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  const controller = new HealthController();

  it('GET /health returns ok', () => {
    expect(controller.health()).toEqual({ status: 'ok' });
  });

  it('GET /ready returns a readiness report with checks', () => {
    const result = controller.ready();
    expect(result.status).toBe('ready');
    expect(result.checks.length).toBeGreaterThan(0);
    expect(result.checks.every((c) => c.status === 'ok')).toBe(true);
  });

  it('is registered as a Nest controller with injectable metadata', () => {
    expect(Reflect.getMetadata('path', HealthController.prototype.health)).toBe('health');
  });
});
