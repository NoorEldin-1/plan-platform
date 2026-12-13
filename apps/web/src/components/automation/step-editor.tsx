'use client';

import { AUTOMATION_TRIGGER_EVENTS } from '@plan/validation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Field, Input, Textarea } from '@plan/ui';
import type { ActionInfo, Hook } from '../../lib/api/automation';
import { NativeSelect } from '../approvals/controls';
import {
  CONDITION_OPS,
  TRIGGER_TYPES,
  emptyTrigger,
  updateAction,
  updateCondition,
  type ActionDraft,
  type BuilderState,
  type ConditionDraft,
  type StepRef,
  type TriggerType,
} from './definition';
import { fieldsOf, fromFieldText, setInput, toFieldText, type FieldSpec } from './schema-form';
import { actionName, eventLabel, permissionLabel, valueLabel } from './step-label';

const CONDITION_PATHS = [
  'resourceId',
  'eventType',
  'payload.to',
  'payload.from',
  'payload.projectId',
  'payload.taskId',
  'payload.code',
];

/** `2027-01-01T09:30:00.000Z` <-> the `datetime-local` value in the browser's time zone. */
function isoToLocal(iso: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
function localToIso(v: string): string {
  const d = new Date(v);
  return v && !Number.isNaN(d.getTime()) ? d.toISOString() : '';
}

function TriggerEditor({
  state,
  hooks,
  disabled,
  onChange,
}: {
  state: BuilderState;
  hooks: Hook[];
  disabled: boolean;
  onChange: (s: BuilderState) => void;
}) {
  const t = useTranslations('automation');
  const tr = state.trigger;
  const set = (trigger: BuilderState['trigger']) => onChange({ ...state, trigger });
  return (
    <div className="stack">
      <Field label={t('trigger.type')}>
        <NativeSelect
          value={tr.type}
          disabled={disabled}
          testId="trigger-type"
          options={TRIGGER_TYPES.map((x) => ({ value: x, label: t(`trigger.types.${x}`) }))}
          onChange={(v) => set(emptyTrigger(v as TriggerType))}
        />
      </Field>
      {tr.type === 'event' ? (
        <Field label={t('trigger.event')} required>
          <NativeSelect
            value={tr.event}
            disabled={disabled}
            testId="trigger-event"
            placeholder={t('builder.choose')}
            options={AUTOMATION_TRIGGER_EVENTS.map((e) => ({ value: e, label: eventLabel(t, e) }))}
            onChange={(event) => set({ type: 'event', event })}
          />
        </Field>
      ) : tr.type === 'schedule' ? (
        <Field label={t('trigger.cron')} hint={t('trigger.cronHint')} required>
          <Input
            value={tr.cron}
            disabled={disabled}
            className="mono"
            dir="ltr"
            placeholder="0 9 * * 1"
            onChange={(e) => set({ type: 'schedule', cron: e.target.value })}
          />
        </Field>
      ) : tr.type === 'at' ? (
        <Field label={t('trigger.at')} hint={t('trigger.atHint')} required>
          <Input
            type="datetime-local"
            value={isoToLocal(tr.at)}
            disabled={disabled}
            onChange={(e) => set({ type: 'at', at: localToIso(e.target.value) })}
          />
        </Field>
      ) : (
        <Field
          label={t('trigger.hook')}
          hint={hooks.length ? undefined : t('trigger.noHooks')}
          required
        >
          <NativeSelect
            value={tr.hookId}
            disabled={disabled}
            placeholder={t('builder.choose')}
            options={hooks
              .filter((h) => h.enabled || h.id === tr.hookId)
              .map((h) => ({ value: h.id, label: h.name }))}
            onChange={(hookId) => set({ type: 'webhook', hookId })}
          />
        </Field>
      )}
    </div>
  );
}

function ConditionEditor({
  state,
  condition,
  disabled,
  onChange,
}: {
  state: BuilderState;
  condition: ConditionDraft;
  disabled: boolean;
  onChange: (s: BuilderState) => void;
}) {
  const t = useTranslations('automation');
  const listId = `au-paths-${condition.id}`;
  const set = (patch: Partial<Omit<ConditionDraft, 'id'>>) =>
    onChange(updateCondition(state, condition.id, patch));
  return (
    <div className="stack">
      <Field label={t('condition.path')} hint={t('condition.pathHint')} required>
        <Input
          value={condition.path}
          disabled={disabled}
          className="mono"
          dir="ltr"
          list={listId}
          data-testid="condition-path"
          onChange={(e) => set({ path: e.target.value })}
        />
      </Field>
      <datalist id={listId}>
        {CONDITION_PATHS.map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>
      <Field label={t('condition.op')}>
        <NativeSelect
          value={condition.op}
          disabled={disabled}
          testId="condition-op"
          options={CONDITION_OPS.map((o) => ({ value: o, label: t(`ops.${o}`) }))}
          onChange={(op) => set({ op: op as ConditionDraft['op'] })}
        />
      </Field>
      {condition.op === 'exists' ? null : (
        <Field
          label={t('condition.value')}
          hint={condition.op === 'in' ? t('condition.listHint') : t('condition.valueHint')}
          required
        >
          <Input
            value={condition.value}
            disabled={disabled}
            data-testid="condition-value"
            onChange={(e) => set({ value: e.target.value })}
          />
        </Field>
      )}
    </div>
  );
}

/** Identity of one generated field of one action (changes when the action type changes). */
export const fieldKey = (action: Pick<ActionDraft, 'id' | 'key'>, name: string): string =>
  `${action.id}:${action.key}:${name}`;

/** One generated field. It keeps the typed text locally, so a half-typed value is never lost or rewritten. */
function SchemaField({
  spec,
  value,
  disabled,
  pendingText,
  onValue,
  onInvalid,
}: {
  spec: FieldSpec;
  value: unknown;
  disabled: boolean;
  /** Text that did not parse when the field was last edited (kept by the builder so it survives reselection). */
  pendingText: string | undefined;
  onValue: (value: unknown) => void;
  /** Reports text that does not parse (it blocks saving) or null once the field parses again. */
  onInvalid: (text: string | null) => void;
}) {
  const t = useTranslations('automation');
  const [text, setText] = useState(() => pendingText ?? toFieldText(spec, value));
  const [error, setError] = useState<string | null>(() => {
    const r = pendingText === undefined ? {} : fromFieldText(spec, pendingText);
    return r.error && r.error !== 'required' ? t(`form.errors.${r.error}`) : null;
  });
  const label = t.has(`fields.${spec.name}`) ? t(`fields.${spec.name}`) : spec.name;
  const hint =
    spec.kind === 'list'
      ? t('form.listHint')
      : spec.kind === 'json'
        ? t('form.jsonHint')
        : spec.format === 'uuid'
          ? t('form.idHint')
          : spec.format === 'date'
            ? t('form.dateHint')
            : t('form.placeholderHint');
  const change = (next: string) => {
    setText(next);
    const r = fromFieldText(spec, next);
    setError(r.error ? t(`form.errors.${r.error}`) : null);
    // A value that does not parse is never stored, and the builder refuses to save until it is fixed.
    onInvalid(r.error && r.error !== 'required' ? next : null);
    if (!r.error) onValue(r.value);
    else if (r.error === 'required') onValue(undefined);
  };
  const common = { disabled, 'data-testid': `input-${spec.name}` };
  return (
    <Field label={label} hint={hint} error={error ?? undefined} required={spec.required}>
      {spec.kind === 'enum' || spec.kind === 'boolean' ? (
        <NativeSelect
          value={text}
          disabled={disabled}
          testId={`input-${spec.name}`}
          placeholder={spec.required ? t('builder.choose') : t('form.none')}
          options={(spec.kind === 'boolean' ? ['true', 'false'] : (spec.options ?? [])).map(
            (o) => ({ value: o, label: valueLabel(t, o) }),
          )}
          onChange={change}
        />
      ) : spec.kind === 'textarea' || spec.kind === 'json' ? (
        <Textarea
          {...common}
          rows={spec.kind === 'json' ? 4 : 3}
          value={text}
          className={spec.kind === 'json' ? 'mono' : undefined}
          dir={spec.kind === 'json' ? 'ltr' : undefined}
          onChange={(e) => change(e.target.value)}
        />
      ) : (
        <Input
          {...common}
          value={text}
          dir={spec.format ? 'ltr' : undefined}
          inputMode={spec.kind === 'number' ? 'numeric' : undefined}
          onChange={(e) => change(e.target.value)}
        />
      )}
    </Field>
  );
}

function ActionEditor({
  state,
  action,
  catalogue,
  disabled,
  onChange,
  invalidFields,
  onFieldInvalid,
}: {
  state: BuilderState;
  action: ActionDraft;
  catalogue: ActionInfo[];
  disabled: boolean;
  onChange: (s: BuilderState) => void;
  invalidFields: ReadonlyMap<string, string>;
  onFieldInvalid: (key: string, text: string | null) => void;
}) {
  const t = useTranslations('automation');
  const info = catalogue.find((a) => a.key === action.key);
  const fields = fieldsOf(info?.inputSchema);
  return (
    <div className="stack">
      <Field
        label={t('action.key')}
        hint={
          info
            ? t('action.needs', { permission: permissionLabel(t, info.requiredPermission) })
            : undefined
        }
        required
      >
        <NativeSelect
          value={action.key}
          disabled={disabled}
          testId="action-key"
          placeholder={t('builder.choose')}
          options={catalogue.map((a) => ({ value: a.key, label: actionName(t, a.key) }))}
          onChange={(key) => onChange(updateAction(state, action.id, { key, input: {} }))}
        />
      </Field>
      {info && fields.length === 0 ? <p className="muted">{t('action.noInput')}</p> : null}
      {fields.map((spec) => (
        <SchemaField
          // A new action (or a new action type) starts its fields afresh.
          key={`${action.id}:${action.key}:${spec.name}`}
          spec={spec}
          value={action.input[spec.name]}
          disabled={disabled}
          pendingText={invalidFields.get(fieldKey(action, spec.name))}
          onInvalid={(text) => onFieldInvalid(fieldKey(action, spec.name), text)}
          onValue={(v) =>
            onChange(
              updateAction(state, action.id, { input: setInput(action.input, spec.name, v) }),
            )
          }
        />
      ))}
    </div>
  );
}

/** The side panel form of the selected step. */
export function StepEditor({
  state,
  step,
  hooks,
  catalogue,
  disabled,
  onChange,
  invalidFields,
  onFieldInvalid,
}: {
  state: BuilderState;
  step: StepRef;
  hooks: Hook[];
  catalogue: ActionInfo[];
  disabled: boolean;
  onChange: (s: BuilderState) => void;
  invalidFields: ReadonlyMap<string, string>;
  onFieldInvalid: (key: string, text: string | null) => void;
}) {
  if (step.kind === 'trigger')
    return <TriggerEditor state={state} hooks={hooks} disabled={disabled} onChange={onChange} />;
  if (step.kind === 'condition')
    return (
      <ConditionEditor
        key={state.conditions[step.index]!.id}
        state={state}
        condition={state.conditions[step.index]!}
        disabled={disabled}
        onChange={onChange}
      />
    );
  return (
    <ActionEditor
      key={state.actions[step.index]!.id}
      state={state}
      action={state.actions[step.index]!}
      catalogue={catalogue}
      disabled={disabled}
      onChange={onChange}
      invalidFields={invalidFields}
      onFieldInvalid={onFieldInvalid}
    />
  );
}
