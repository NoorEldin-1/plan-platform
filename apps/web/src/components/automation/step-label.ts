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
): { title: string; summary: string } {
  if (step.kind === 'trigger') {
    const tr = s.trigger;
    const title = t(`trigger.types.${tr.type}`);
    const summary =
      tr.type === 'event'
        ? tr.event || t('builder.notSet')
        : tr.type === 'schedule'
          ? tr.cron || t('builder.notSet')
          : tr.type === 'at'
            ? tr.at || t('builder.notSet')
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
