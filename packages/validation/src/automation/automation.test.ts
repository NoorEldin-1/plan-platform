import { describe, expect, it } from 'vitest';
import {
  createDestinationBody,
  isPlaceholderPath,
  minCronIntervalMs,
  nextCronTime,
  parseCron,
  placeholderPaths,
  workflowDefinition,
} from './index.js';

const at = (iso: string): Date => new Date(iso);

describe('cron', () => {
  it('fires at the next matching minute, strictly after the reference', () => {
    expect(nextCronTime('*/15 * * * *', at('2026-03-01T10:07:30Z')).toISOString()).toBe(
      '2026-03-01T10:15:00.000Z',
    );
    expect(nextCronTime('*/15 * * * *', at('2026-03-01T10:15:00Z')).toISOString()).toBe(
      '2026-03-01T10:30:00.000Z',
    );
  });

  it('rolls over hours, days, months and years', () => {
    expect(nextCronTime('0 8 * * *', at('2026-03-01T09:00:00Z')).toISOString()).toBe(
      '2026-03-02T08:00:00.000Z',
    );
    expect(nextCronTime('30 6 1 1 *', at('2026-03-01T00:00:00Z')).toISOString()).toBe(
      '2027-01-01T06:30:00.000Z',
    );
  });

  it('day-of-week, with 7 meaning Sunday, and OR semantics when both day fields are set', () => {
    // 2026-03-01 is a Sunday
    expect(nextCronTime('0 9 * * 7', at('2026-02-27T00:00:00Z')).toISOString()).toBe(
      '2026-03-01T09:00:00.000Z',
    );
    expect(nextCronTime('0 9 * * 1-5', at('2026-02-28T10:00:00Z')).toISOString()).toBe(
      '2026-03-02T09:00:00.000Z',
    );
    // the 15th OR any Monday
    expect(nextCronTime('0 0 15 * 1', at('2026-03-03T00:00:00Z')).toISOString()).toBe(
      '2026-03-09T00:00:00.000Z',
    );
  });

  it('rejects malformed, out-of-range and never-firing expressions', () => {
    for (const bad of [
      '* * * *',
      '60 * * * *',
      '* 24 * * *',
      '5-1 * * * *',
      'a * * * *',
      '*/0 * * * *',
    ])
      expect(() => parseCron(bad), bad).toThrow();
    expect(() => nextCronTime('0 0 31 2 *', at('2026-01-01T00:00:00Z'))).toThrow(/never fires/);
  });

  it('measures the smallest interval between fires', () => {
    expect(minCronIntervalMs('*/5 * * * *', at('2026-01-01T00:00:00Z'))).toBe(300_000);
    expect(minCronIntervalMs('0,1 * * * *', at('2026-01-01T00:00:00Z'))).toBe(60_000);
  });
});

describe('workflowDefinition', () => {
  const ok = {
    trigger: { type: 'event', event: 'task.status_changed' },
    conditions: [{ path: 'payload.to', op: 'eq', value: 'submitted' }],
    actions: [{ key: 'task.create', input: { projectId: '{{trigger.payload.projectId}}' } }],
  };

  it('accepts a complete definition', () => {
    expect(workflowDefinition.safeParse(ok).success).toBe(true);
  });

  it('rejects unsupported events, schedules that fire too often, bad conditions and empty action lists', () => {
    const bad = [
      { ...ok, trigger: { type: 'event', event: 'notification.requested' } },
      { ...ok, trigger: { type: 'schedule', cron: '* * * * *' } },
      { ...ok, trigger: { type: 'schedule', cron: 'nope' } },
      { ...ok, trigger: { type: 'webhook', hookId: 'x' } },
      { ...ok, conditions: [{ path: 'secret', op: 'eq', value: 1 }] },
      { ...ok, conditions: [{ path: 'payload.to', op: 'in', value: 'a' }] },
      { ...ok, conditions: [{ path: 'payload.to', op: 'exists', value: 'a' }] },
      { ...ok, actions: [] },
      { ...ok, actions: Array.from({ length: 11 }, () => ok.actions[0]) },
      { ...ok, actions: [{ key: 'DROP TABLE', input: {} }] },
      { ...ok, extra: true },
    ];
    for (const b of bad)
      expect(workflowDefinition.safeParse(b).success, JSON.stringify(b)).toBe(false);
  });

  it('accepts a schedule every 5 minutes and a one-shot time', () => {
    expect(
      workflowDefinition.safeParse({ ...ok, trigger: { type: 'schedule', cron: '*/5 * * * *' } })
        .success,
    ).toBe(true);
    expect(
      workflowDefinition.safeParse({ ...ok, trigger: { type: 'at', at: '2027-01-01T00:00:00Z' } })
        .success,
    ).toBe(true);
  });
});

describe('placeholders', () => {
  it('finds every reference and only allows trigger/run paths', () => {
    expect(placeholderPaths({ a: ['{{trigger.resourceId}}', { b: 'x {{ run.id }}' }] })).toEqual([
      'trigger.resourceId',
      'run.id',
    ]);
    expect(isPlaceholderPath('trigger.payload.projectId')).toBe(true);
    expect(isPlaceholderPath('trigger.payload')).toBe(false);
    expect(isPlaceholderPath('env.SECRET')).toBe(false);
    expect(isPlaceholderPath('trigger.payload.__proto__.x')).toBe(true); // resolved with own-property lookups only
  });
});

describe('createDestinationBody', () => {
  it('refuses credentials in the URL and non-http schemes', () => {
    expect(
      createDestinationBody.safeParse({ name: 'x', url: 'https://hooks.example.com/a' }).success,
    ).toBe(true);
    expect(
      createDestinationBody.safeParse({ name: 'x', url: 'https://u:p@hooks.example.com' }).success,
    ).toBe(false);
    expect(createDestinationBody.safeParse({ name: 'x', url: 'file:///etc/passwd' }).success).toBe(
      false,
    );
    expect(createDestinationBody.safeParse({ name: 'x', url: 'not a url' }).success).toBe(false);
  });
});
