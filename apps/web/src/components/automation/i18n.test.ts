import { describe, expect, it } from 'vitest';
import {
  AUTOMATION_RUN_STATUSES,
  AUTOMATION_TRIGGER_EVENTS,
  TASK_PRIORITIES,
  TASK_STATUSES,
} from '@plan/validation';
import ar from '../../../messages/ar.json';
import en from '../../../messages/en.json';
import { issueLocation } from './step-label';

type Tree = Record<string, unknown>;
const get = (tree: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((o, k) => (o as Tree | undefined)?.[k], tree);

/** The values the builder shows that come from the API (events, enums, permissions, run errors). */
const keys = [
  ...AUTOMATION_TRIGGER_EVENTS.map((e) => `events.${e.replace(/\./g, '_')}`),
  ...[...TASK_PRIORITIES, ...TASK_STATUSES, 'day', 'week', 'month', 'csv', 'true', 'false'].map(
    (v) => `values.${v}`,
  ),
  ...[
    'task.create',
    'task.transition',
    'automation.manage',
    'approval.request',
    'report.export',
  ].map((p) => `permissions.${p.replace(/\./g, '_')}`),
  ...[...AUTOMATION_RUN_STATUSES, 'denied'].map((s) => `status.${s}`),
];

describe('automation labels come from the catalogue in both languages (no raw keys on Arabic screens)', () => {
  it.each(['en', 'ar'] as const)('%s has a label for every API value', (locale) => {
    const messages = (locale === 'en' ? en : ar) as Tree;
    const missing = keys.filter((k) => typeof get(messages.automation, k) !== 'string');
    expect(missing).toEqual([]);
  });

  it('names validation issues in the user language', () => {
    const t = Object.assign(
      (key: string, values?: Record<string, string | number>) =>
        String(get((ar as Tree).automation, key)).replace('{n}', String(values?.n ?? '')),
      { has: (key: string) => typeof get((ar as Tree).automation, key) === 'string' },
    );
    expect(issueLocation(t, 'actions.1.input.title')).toBe('الإجراء 2 · العنوان');
    expect(issueLocation(t, 'trigger.cron')).toBe('المشغّل · الجدول (cron بتوقيت UTC)');
    expect(issueLocation(t, 'conditions.0.value')).toBe('الشرط 1 · القيمة');
    expect(issueLocation(t, 'actions.0.key')).toBe('الإجراء 1 · الإجراء');
    expect(issueLocation(t, '')).toBe('تعريف مسار العمل');
  });
});
