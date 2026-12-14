import type { Hook } from '../../lib/api/automation';
import type { BuilderState, StepRef } from './definition';

type T = {
  (key: string, values?: Record<string, string | number>): string;
  has(key: string): boolean;
};

/** Translated action name (`automation.actionNames.<key>` with the dots made safe), or the raw key. */
export function actionName(t: T, key: string): string {
  const k = `actionNames.${key.replace(/\./g, '_')}`;
  return key ? (t.has(k) ? t(k) : key) : t('builder.noAction');
}

/** Title and one-line summary of a step, for the canvas node and the keyboard step list. */
export function describeStep(
  t: T,
  s: BuilderState,
  step: StepRef,
  hooks: Hook[],
  /** Locale formatting of a one-time trigger's instant (never the raw ISO string). */
  formatDate: (iso: string) => string,
): { title: string; summary: string } {
  if (step.kind === 'trigger') {
    const tr = s.trigger;
    const title = t(`trigger.types.${tr.type}`);
    const summary =
      tr.type === 'event'
        ? tr.event
          ? eventLabel(t, tr.event)
          : t('builder.notSet')
        : tr.type === 'schedule'
          ? tr.cron || t('builder.notSet')
          : tr.type === 'at'
            ? tr.at && !Number.isNaN(Date.parse(tr.at))
              ? formatDate(tr.at)
              : t('builder.notSet')
            : (hooks.find((h) => h.id === tr.hookId)?.name ?? (tr.hookId || t('builder.notSet')));
    return { title, summary };
  }
  if (step.kind === 'condition') {
    const c = s.conditions[step.index]!;
    return {
      title: t('builder.conditionN', { n: step.index + 1 }),
      summary: c.path
        ? `${c.path} ${t(`ops.${c.op}`)}${c.op === 'exists' ? '' : ` ${c.value}`}`
        : t('builder.notSet'),
    };
  }
  const a = s.actions[step.index]!;
  return { title: t('builder.actionN', { n: step.index + 1 }), summary: actionName(t, a.key) };
}

const TRIGGER_FIELD: Record<string, string> = {
  event: 'trigger.event',
  cron: 'trigger.cron',
  at: 'trigger.at',
  hookId: 'trigger.hook',
  type: 'trigger.type',
};
const CONDITION_FIELD: Record<string, string> = {
  path: 'condition.path',
  op: 'condition.op',
  value: 'condition.value',
};

/**
 * Where a validation issue from the API points (`actions.1.input.title` -> "Action 2 · Title"), in the user's
 * language. The API's own message is English and technical, so the builder shows this instead.
 */
export function issueLocation(t: T, path: string): string {
  const [head, second, third, fourth] = path.split('.');
  const n = Number(second);
  if (head === 'trigger') {
    const field = second && TRIGGER_FIELD[second];
    return field ? `${t('builder.trigger')} · ${t(field)}` : t('builder.trigger');
  }
  if (head === 'conditions' && Number.isInteger(n)) {
    const field = third && CONDITION_FIELD[third];
    const step = t('builder.conditionN', { n: n + 1 });
    return field ? `${step} · ${t(field)}` : step;
  }
  if (head === 'actions' && Number.isInteger(n)) {
    const step = t('builder.actionN', { n: n + 1 });
    if (third === 'key') return `${step} · ${t('action.key')}`;
    if (third === 'input' && fourth)
      return `${step} · ${t.has(`fields.${fourth}`) ? t(`fields.${fourth}`) : fourth}`;
    return step;
  }
  return t('builder.definition');
}

/** A translated label for a known option value (priorities, statuses, booleans...); the raw value otherwise. */
export function valueLabel(t: T, value: string): string {
  const k = `values.${value}`;
  return t.has(k) ? t(k) : value;
}

/** A translated name for a trigger event key (`task.created` -> "Task created"). */
export function eventLabel(t: T, event: string): string {
  const k = `events.${event.replace(/\./g, '_')}`;
  return t.has(k) ? t(k) : event;
}

/** A translated name for a permission key (`task.create` -> "Create tasks"). */
export function permissionLabel(t: T, key: string): string {
  const k = `permissions.${key.replace(/\./g, '_')}`;
  return t.has(k) ? t(k) : key;
}
