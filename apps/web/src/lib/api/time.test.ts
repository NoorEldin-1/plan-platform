import { describe, expect, it, vi } from 'vitest';
import { OrgApiError, type OrgTransport } from './org';
import { createHttpTimeApi } from './time';

const transport = (status: number, body: unknown) => {
  const request = vi.fn(async () => ({ status, body }));
  return { t: { request } satisfies OrgTransport, request };
};

describe('createHttpTimeApi', () => {
  it('addresses the timer and entries with encoded ids and the optimistic version', async () => {
    const { t, request } = transport(200, {});
    const api = createHttpTimeApi(t);
    await api.current();
    expect(request).toHaveBeenCalledWith('GET', '/time/current', undefined);
    await api.start({ taskId: 't1' });
    expect(request).toHaveBeenCalledWith('POST', '/time/start', { taskId: 't1' });
    await api.stop('e/1');
    expect(request).toHaveBeenCalledWith('POST', '/time/stop', { entryId: 'e/1' });
    await api.list({ from: '2026-12-01' });
    expect(request).toHaveBeenCalledWith('GET', '/time/entries?from=2026-12-01', undefined);
    await api.correct('e/1', 2, 'why', { durationMinutes: 5 });
    expect(request).toHaveBeenCalledWith('PATCH', '/time/entries/e%2F1', {
      expectedVersion: 2,
      reason: 'why',
      durationMinutes: 5,
    });
    await api.voidEntry('e1', 3, 'dup');
    expect(request).toHaveBeenCalledWith('POST', '/time/entries/e1/void', {
      expectedVersion: 3,
      reason: 'dup',
    });
  });

  it('turns API errors into OrgApiError with the stable code', async () => {
    const { t } = transport(409, { error: { code: 'TIMER_ALREADY_RUNNING', message: 'x' } });
    await expect(createHttpTimeApi(t).start({ taskId: 't' })).rejects.toMatchObject({
      status: 409,
      code: 'TIMER_ALREADY_RUNNING',
    });
    await expect(createHttpTimeApi(t).start({ taskId: 't' })).rejects.toBeInstanceOf(OrgApiError);
  });
});

describe('createHttpTimeApi history', () => {
  it('reads one entry with its revisions', async () => {
    const { t, request } = transport(200, { entry: {}, revisions: [] });
    await createHttpTimeApi(t).get('e/1');
    expect(request).toHaveBeenCalledWith('GET', '/time/entries/e%2F1', undefined);
  });
});
