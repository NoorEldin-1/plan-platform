'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { Badge, Button, Card, Field, Icon, Input, Switch, useToast } from '@plan/ui';
import {
  createTemplateAction,
  publishTemplateVersionAction,
} from '../../app/(shell)/approvals/actions';
import type { ApprovalTemplateDetail } from '../../lib/api/approvals';
import {
  APPROVER_TYPES,
  CONDITION_OPS,
  emptyApprover,
  emptyEditorState,
  emptyOwner,
  fromDefinition,
  newStep,
  sameDefinition,
  toDefinition,
  validateEditor,
  type ApproverType,
  type EditorApprover,
  type EditorCondition,
  type EditorOwner,
  type EditorState,
  type EditorStep,
  type Problem,
  type RuleMode,
} from '../../lib/approvals/definition';
import { useFormat } from '../../lib/use-format';
import { NativeSelect } from './controls';
import { useErrorMessage } from './use-approval-actions';

export interface Option {
  value: string;
  label: string;
}

const KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

type Leaf = Extract<EditorCondition, { kind: 'leaf' }>;

function OwnerEditor({
  value,
  onChange,
  members,
  roles,
  label,
  invalid,
  idPrefix,
}: {
  value: EditorOwner;
  onChange: (next: EditorOwner) => void;
  members: Option[];
  roles: Option[];
  label: string;
  invalid?: boolean;
  idPrefix: string;
}) {
  const t = useTranslations('approvals.templates');
  return (
    <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }}>
      <Field label={label}>
        <NativeSelect
          testId={`${idPrefix}-type`}
          value={value.type}
          onChange={(v) => onChange({ ...value, type: v as 'person' | 'role' })}
          options={[
            { value: 'person', label: t('approverType.person') },
            { value: 'role', label: t('approverType.role') },
          ]}
        />
      </Field>
      <Field label={value.type === 'person' ? t('approverPerson') : t('approverRole')}>
        <NativeSelect
          testId={`${idPrefix}-value`}
          invalid={invalid}
          value={value.type === 'person' ? value.membershipId : value.roleKey}
          onChange={(v) =>
            onChange(
              value.type === 'person' ? { ...value, membershipId: v } : { ...value, roleKey: v },
            )
          }
          options={value.type === 'person' ? members : roles}
          placeholder={t('choose')}
        />
      </Field>
    </div>
  );
}

function ApproverRow({
  approver,
  index,
  stepIndex,
  onChange,
  onRemove,
  removable,
  members,
  roles,
  invalid,
}: {
  approver: EditorApprover;
  index: number;
  stepIndex: number;
  onChange: (next: EditorApprover) => void;
  onRemove: () => void;
  removable: boolean;
  members: Option[];
  roles: Option[];
  invalid: boolean;
}) {
  const t = useTranslations('approvals.templates');
  const id = `step-${stepIndex}-approver-${index}`;
  return (
    <div className="row wrap" style={{ gap: 8, alignItems: 'flex-end' }} data-testid="approver-row">
      <Field label={t('approverKind', { n: index + 1 })}>
        <NativeSelect
          testId={`${id}-type`}
          value={approver.type}
          onChange={(v) => onChange({ ...approver, type: v as ApproverType })}
          options={APPROVER_TYPES.map((x) => ({ value: x, label: t(`approverType.${x}`) }))}
        />
      </Field>
      {approver.type === 'person' ? (
        <Field label={t('approverPerson')}>
          <NativeSelect
            testId={`${id}-value`}
            invalid={invalid}
            value={approver.membershipId}
            onChange={(v) => onChange({ ...approver, membershipId: v })}
            options={members}
            placeholder={t('choose')}
          />
        </Field>
      ) : null}
      {approver.type === 'role' ? (
        <Field label={t('approverRole')}>
          <NativeSelect
            testId={`${id}-value`}
            invalid={invalid}
            value={approver.roleKey}
            onChange={(v) => onChange({ ...approver, roleKey: v })}
            options={roles}
            placeholder={t('choose')}
          />
        </Field>
      ) : null}
      {approver.type === 'reporting_line' ? (
        <Field label={t('approverLevel')} hint={t('approverLevelHint')}>
          <Input
            type="number"
            min={1}
            max={10}
            value={approver.level}
            invalid={invalid}
            onChange={(e) => onChange({ ...approver, level: e.target.value })}
          />
        </Field>
      ) : null}
      {approver.type === 'request_list' ? (
        <Field label={t('approverField')} hint={t('approverFieldHint')}>
          <Input
            value={approver.field}
            invalid={invalid}
            onChange={(e) => onChange({ ...approver, field: e.target.value })}
          />
        </Field>
      ) : null}
      {approver.type === 'department_manager' ? (
        <p className="muted ap-p" style={{ alignSelf: 'center' }}>
          {t('approverManagerHint')}
        </p>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        icon="trash"
        aria-label={t('removeApprover', { n: index + 1 })}
        disabled={!removable}
        onClick={onRemove}
      />
    </div>
  );
}

function StepEditor({
  step,
  index,
  count,
  open,
  problems,
  attempted,
  members,
  roles,
  onToggle,
  onChange,
  onMove,
  onRemove,
}: {
  step: EditorStep;
  index: number;
  count: number;
  open: boolean;
  problems: Problem[];
  attempted: boolean;
  members: Option[];
  roles: Option[];
  onToggle: () => void;
  onChange: (next: EditorStep) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  const t = useTranslations('approvals.templates');
  const own = problems.filter((p) => p.step === index);
  const err = (field: string): string | undefined => {
    const p = attempted ? own.find((x) => x.field === field) : undefined;
    return p ? t(`problems.${p.code}`) : undefined;
  };
  const bad = attempted && own.length > 0;
  const set = (patch: Partial<EditorStep>) => onChange({ ...step, ...patch });
  const leaf: Leaf | null = step.condition.kind === 'leaf' ? step.condition : null;
  const setLeaf = (patch: Partial<Leaf>) => {
    if (leaf) set({ condition: { ...leaf, ...patch } });
  };
  const parallel = step.approvers.length > 1;
  const summary = [
    parallel ? t('parallelCount', { count: step.approvers.length }) : t('single'),
    parallel
      ? step.mode === 'quorum'
        ? t('ruleQuorumShort', { required: step.required || '?' })
        : t(`rule.${step.mode}`)
      : null,
    step.condition.kind !== 'none' ? t('conditional') : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const bodyId = `step-body-${step.uid}`;
  const approverBad = step.approvers.some((_, j) => err(`approver-${j}`));

  return (
    <li className={`ap-sed${open ? ' open' : ''}${bad ? ' bad' : ''}`} data-testid="step-editor">
      <div className="ap-sed-head">
        <span className="ap-sed-n" aria-hidden="true">
          {index + 1}
        </span>
        <span />
        <button
          type="button"
          className="ap-sed-title"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onToggle}
          data-testid={`step-toggle-${index}`}
        >
          <b>{step.name.trim() || t('untitledStep')}</b>
          <span className="ap-sed-sum muted">{summary}</span>
        </button>
        <div className="row" style={{ gap: 2 }}>
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="arrowUp"
            aria-label={t('moveUp', { n: index + 1 })}
            disabled={index === 0}
            onClick={() => onMove(-1)}
          />
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="arrowDown"
            aria-label={t('moveDown', { n: index + 1 })}
            disabled={index === count - 1}
            onClick={() => onMove(1)}
          />
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="trash"
            aria-label={t('removeStep', { n: index + 1 })}
            disabled={count === 1}
            onClick={onRemove}
          />
        </div>
      </div>
      <div className="ap-sed-body" id={bodyId} hidden={!open}>
        <Field label={t('stepName')} required error={err('name')}>
          <Input
            value={step.name}
            maxLength={200}
            onChange={(e) => set({ name: e.target.value })}
            data-testid={`step-${index}-name`}
          />
        </Field>

        <div className="col" style={{ gap: 10 }}>
          <b>{t('approversTitle')}</b>
          {err('approvers') ? (
            <div className="error-text">
              <Icon name="alert" size={12} /> <span>{err('approvers')}</span>
            </div>
          ) : null}
          {step.approvers.map((a, j) => (
            <ApproverRow
              key={a.uid}
              approver={a}
              index={j}
              stepIndex={index}
              members={members}
              roles={roles}
              invalid={Boolean(err(`approver-${j}`))}
              removable={step.approvers.length > 1}
              onChange={(next) =>
                set({ approvers: step.approvers.map((x, k) => (k === j ? next : x)) })
              }
              onRemove={() => set({ approvers: step.approvers.filter((_, k) => k !== j) })}
            />
          ))}
          {approverBad ? (
            <div className="error-text">
              <Icon name="alert" size={12} /> <span>{t('problems.approverMissing')}</span>
            </div>
          ) : null}
          <div>
            <Button
              size="sm"
              icon="plus"
              onClick={() => set({ approvers: [...step.approvers, emptyApprover()] })}
              data-testid={`step-${index}-add-approver`}
            >
              {t('addApprover')}
            </Button>
          </div>
        </div>

        <div className="ap-rule">
          <div className="form-grid">
            <Field label={t('ruleLabel')} hint={parallel ? undefined : t('ruleSingleHint')}>
              <NativeSelect
                testId={`step-${index}-rule`}
                value={step.mode}
                onChange={(v) => set({ mode: v as RuleMode })}
                options={[
                  { value: 'all', label: t('rule.all') },
                  { value: 'any', label: t('rule.any') },
                  { value: 'quorum', label: t('rule.quorum') },
                ]}
              />
            </Field>
            {step.mode === 'quorum' ? (
              <Field label={t('quorumRequired')} error={err('required')}>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={step.required}
                  onChange={(e) => set({ required: e.target.value })}
                  data-testid={`step-${index}-quorum`}
                />
              </Field>
            ) : null}
          </div>
          <p className="ap-rule-prev">
            <Icon name="info" size={14} />
            <span>
              {step.mode === 'quorum'
                ? t('ruleExplain.quorum', {
                    required: step.required || '?',
                    total: step.approvers.length,
                  })
                : t(`ruleExplain.${step.mode}`)}
            </span>
          </p>
        </div>

        <div className="col" style={{ gap: 10 }}>
          <b>{t('conditionTitle')}</b>
          {step.condition.kind === 'composite' ? (
            <div className="row wrap" style={{ gap: 8 }}>
              <span className="muted">{t('conditionComposite')}</span>
              <Button size="sm" onClick={() => set({ condition: { kind: 'none' } })}>
                {t('conditionRemove')}
              </Button>
            </div>
          ) : (
            <>
              <Field label={t('conditionWhen')} hint={t('conditionHint')}>
                <NativeSelect
                  testId={`step-${index}-condition-mode`}
                  value={step.condition.kind}
                  onChange={(v) =>
                    set({
                      condition:
                        v === 'none'
                          ? { kind: 'none' }
                          : { kind: 'leaf', field: 'amount', op: 'gte', value: '' },
                    })
                  }
                  options={[
                    { value: 'none', label: t('conditionAlways') },
                    { value: 'leaf', label: t('conditionOnly') },
                  ]}
                />
              </Field>
              {leaf ? (
                <div className="form-grid">
                  <Field
                    label={t('conditionField')}
                    hint={t('conditionFieldHint')}
                    error={err('conditionField')}
                  >
                    <Input
                      value={leaf.field}
                      spellCheck={false}
                      onChange={(e) => setLeaf({ field: e.target.value })}
                      data-testid={`step-${index}-condition-field`}
                    />
                  </Field>
                  <Field label={t('conditionOp')}>
                    <NativeSelect
                      testId={`step-${index}-condition-op`}
                      value={leaf.op}
                      onChange={(v) => setLeaf({ op: v as Leaf['op'] })}
                      options={CONDITION_OPS.map((o) => ({ value: o, label: t(`op.${o}`) }))}
                    />
                  </Field>
                  {leaf.op !== 'exists' ? (
                    <Field
                      label={t('conditionValue')}
                      hint={
                        leaf.op === 'in' || leaf.op === 'nin' ? t('conditionListHint') : undefined
                      }
                      error={err('conditionValue')}
                    >
                      <Input
                        value={leaf.value}
                        onChange={(e) => setLeaf({ value: e.target.value })}
                        data-testid={`step-${index}-condition-value`}
                      />
                    </Field>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="col" style={{ gap: 10 }}>
          <b>{t('timingTitle')}</b>
          <div className="form-grid ap-sed-time">
            <Field label={t('dueInHours')} error={err('dueInHours')}>
              <Input
                type="number"
                min={1}
                value={step.dueInHours}
                onChange={(e) => set({ dueInHours: e.target.value })}
                data-testid={`step-${index}-due`}
              />
            </Field>
            <Field label={t('remindAfterHours')} error={err('remindAfterHours')}>
              <Input
                type="number"
                min={1}
                value={step.remindAfterHours}
                onChange={(e) => set({ remindAfterHours: e.target.value })}
              />
            </Field>
            <Field label={t('escalateAfterHours')} error={err('escalateAfterHours')}>
              <Input
                type="number"
                min={1}
                value={step.escalateAfterHours}
                onChange={(e) => set({ escalateAfterHours: e.target.value })}
              />
            </Field>
          </div>
          <Field label={t('escalateTo')} error={err('escalateTo')}>
            <NativeSelect
              testId={`step-${index}-escalate-mode`}
              value={step.escalateTo ? 'set' : ''}
              onChange={(v) => set({ escalateTo: v ? emptyOwner() : null })}
              options={[{ value: 'set', label: t('escalateToSet') }]}
              placeholder={t('escalateToNone')}
            />
          </Field>
          {step.escalateTo ? (
            <OwnerEditor
              idPrefix={`step-${index}-escalate`}
              label={t('escalateToType')}
              value={step.escalateTo}
              onChange={(next) => set({ escalateTo: next })}
              members={members}
              roles={roles}
              invalid={Boolean(err('escalateTo'))}
            />
          ) : null}
        </div>
      </div>
    </li>
  );
}

export function TemplateEditor({
  template,
  members,
  roles,
}: {
  /** null = a new template. */
  template: ApprovalTemplateDetail | null;
  members: Option[];
  roles: Option[];
}) {
  const t = useTranslations('approvals.templates');
  const router = useRouter();
  const toast = useToast();
  const f = useFormat();
  const message = useErrorMessage();
  const [name, setName] = useState(template?.name ?? '');
  const [key, setKey] = useState(template?.key ?? '');
  const [resourceType, setResourceType] = useState(template?.resourceType ?? '');
  const [state, setState] = useState<EditorState>(() =>
    template ? fromDefinition(template.latest.definition) : emptyEditorState(),
  );
  const [open, setOpen] = useState<Set<string>>(
    () => new Set(state.steps.map((s) => s.uid).slice(0, 1)),
  );
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [server, setServer] = useState<{ text: string; lines: string[] } | null>(null);

  const problems = useMemo(() => validateEditor(state), [state]);
  const metaErrors = {
    name: name.trim() === '' || name.length > 200,
    key: !template && !KEY_PATTERN.test(key),
    resourceType: !template && (resourceType.trim() === '' || resourceType.length > 100),
  };
  const metaCount = Object.values(metaErrors).filter(Boolean).length;
  const valid = problems.length === 0 && metaCount === 0;
  const dirty = useMemo(
    () => !template || !sameDefinition(template.latest.definition, toDefinition(state)),
    [template, state],
  );
  const nextVersion = template ? template.latestVersion + 1 : 1;
  const ownerBad = attempted && problems.some((p) => p.field === 'exceptionOwner');

  const patchStep = (uid: string, next: EditorStep) =>
    setState((s) => ({ ...s, steps: s.steps.map((x) => (x.uid === uid ? next : x)) }));
  const move = (i: number, delta: -1 | 1) =>
    setState((s) => {
      const steps = [...s.steps];
      const [moved] = steps.splice(i, 1);
      steps.splice(i + delta, 0, moved!);
      return { ...s, steps };
    });
  const toggle = (uid: string) =>
    setOpen((cur) => {
      const next = new Set(cur);
      if (!next.delete(uid)) next.add(uid);
      return next;
    });
  const addStep = () => {
    const step = newStep(state.steps.map((x) => x.key));
    setState((s) => ({ ...s, steps: [...s.steps, step] }));
    setOpen((cur) => new Set(cur).add(step.uid));
  };

  async function publish() {
    setAttempted(true);
    setServer(null);
    if (!valid || busy) return;
    setBusy(true);
    const definition = toDefinition(state);
    const result = template
      ? await publishTemplateVersionAction(template.id, {
          definition,
          expectedLatestVersion: template.latestVersion,
        })
      : await createTemplateAction({
          key,
          name: name.trim(),
          resourceType: resourceType.trim(),
          definition,
        });
    setBusy(false);
    if (!result.ok) {
      const details = (result.error.details ?? {}) as {
        fields?: Record<string, string[]>;
        problems?: string[];
      };
      const lines = [
        ...Object.entries(details.fields ?? {}).map(
          ([path, msgs]) => `${path}: ${msgs.join(', ')}`,
        ),
        ...(details.problems ?? []),
      ];
      setServer({ text: message(result.error), lines });
      if (result.error.code === 'STALE_VERSION') router.refresh();
      return;
    }
    toast(t('published', { version: result.data.latestVersion }), {
      tone: 'green',
      icon: 'check',
    });
    if (template) router.refresh();
    else router.push(`/approvals/templates/${result.data.id}`);
  }

  return (
    <>
      {attempted && !valid ? (
        <div className="banner danger ap-errsum" role="alert" data-testid="editor-errors">
          {t('fixErrors', { count: problems.length + metaCount })}
        </div>
      ) : null}
      {server ? (
        <div className="banner danger ap-errsum" role="alert" data-testid="editor-server-error">
          <div className="col" style={{ gap: 4 }}>
            <b>{server.text}</b>
            {server.lines.length ? (
              <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                {server.lines.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="ap-ed">
        <div className="ap-ed-main">
          <Card className="ap-card">
            <div className="card-head">
              <h2 className="h3">{t('detailsTitle')}</h2>
            </div>
            <div className="form-grid">
              <Field
                label={t('name')}
                required
                error={attempted && metaErrors.name ? t('problems.name') : undefined}
              >
                <Input
                  value={name}
                  maxLength={200}
                  onChange={(e) => setName(e.target.value)}
                  data-testid="template-name"
                />
              </Field>
              <Field
                label={t('key')}
                required
                hint={template ? t('keyLocked') : t('keyHint')}
                error={attempted && metaErrors.key ? t('problems.key') : undefined}
              >
                <Input
                  value={key}
                  readOnly={Boolean(template)}
                  spellCheck={false}
                  onChange={(e) => setKey(e.target.value)}
                  data-testid="template-key"
                />
              </Field>
              <Field
                label={t('resourceType')}
                required
                hint={template ? t('resourceTypeLocked') : t('resourceTypeHint')}
                error={
                  attempted && metaErrors.resourceType ? t('problems.resourceType') : undefined
                }
              >
                <Input
                  value={resourceType}
                  readOnly={Boolean(template)}
                  spellCheck={false}
                  onChange={(e) => setResourceType(e.target.value)}
                  data-testid="template-resource-type"
                />
              </Field>
            </div>
          </Card>

          <Card className="ap-card">
            <div className="card-head">
              <div>
                <h2 className="h3">{t('stepsTitle')}</h2>
                <p className="sub muted">{t('stepsSub')}</p>
              </div>
            </div>
            <ol className="ap-steps-ed" data-testid="step-editors">
              {state.steps.map((step, i) => (
                <StepEditor
                  key={step.uid}
                  step={step}
                  index={i}
                  count={state.steps.length}
                  open={open.has(step.uid)}
                  problems={problems}
                  attempted={attempted}
                  members={members}
                  roles={roles}
                  onToggle={() => toggle(step.uid)}
                  onChange={(next) => patchStep(step.uid, next)}
                  onMove={(d) => move(i, d)}
                  onRemove={() =>
                    setState((s) => ({ ...s, steps: s.steps.filter((x) => x.uid !== step.uid) }))
                  }
                />
              ))}
            </ol>
            <div style={{ marginTop: 12 }}>
              <Button
                icon="plus"
                onClick={addStep}
                data-testid="add-step"
                disabled={state.steps.length >= 20}
              >
                {t('addStep')}
              </Button>
            </div>
          </Card>

          <Card className="ap-card">
            <div className="card-head">
              <h2 className="h3">{t('safetyTitle')}</h2>
            </div>
            <OwnerEditor
              idPrefix="exception-owner"
              label={t('exceptionOwner')}
              value={state.exceptionOwner}
              onChange={(next) => setState((s) => ({ ...s, exceptionOwner: next }))}
              members={members}
              roles={roles}
              invalid={ownerBad}
            />
            <p className="muted ap-p ap-sodhint">{t('exceptionOwnerHint')}</p>
            {ownerBad ? (
              <div className="error-text">
                <Icon name="alert" size={12} /> <span>{t('problems.exceptionOwner')}</span>
              </div>
            ) : null}
            <div style={{ marginTop: 14 }}>
              <Switch
                label={t('separationOfDuties')}
                checked={state.separationOfDuties}
                onChange={(e) => setState((s) => ({ ...s, separationOfDuties: e.target.checked }))}
                data-testid="separation-of-duties"
              />
              <p className="muted ap-p ap-sodhint">
                {state.separationOfDuties ? t('sodOn') : t('sodOff')}
              </p>
            </div>
          </Card>
        </div>

        <div className="ap-ed-side">
          <Card className="ap-card">
            <div className="card-head">
              <h2 className="h3">{t('publishTitle')}</h2>
            </div>
            <p className="ap-pubnote muted" data-testid="publish-note">
              {template
                ? t('publishNoteExisting', { current: template.latestVersion, next: nextVersion })
                : t('publishNoteNew')}
            </p>
            <ul className="ap-pv-list">
              <li>
                <Icon name="layers" size={14} /> {t('previewSteps', { count: state.steps.length })}
              </li>
              <li>
                <Icon name="users" size={14} />{' '}
                {t('previewParallel', {
                  count: state.steps.filter((s) => s.approvers.length > 1).length,
                })}
              </li>
              <li>
                <Icon name="git" size={14} />{' '}
                {t('previewConditional', {
                  count: state.steps.filter((s) => s.condition.kind !== 'none').length,
                })}
              </li>
            </ul>
            <div className="row wrap" style={{ gap: 8 }}>
              <Button
                variant="dark"
                icon="upload"
                loading={busy}
                disabled={!dirty}
                onClick={publish}
                data-testid="publish-template"
              >
                {template ? t('publishVersion', { version: nextVersion }) : t('publishNew')}
              </Button>
              <Link className="btn" href="/approvals/templates">
                {t('back')}
              </Link>
            </div>
            {!dirty ? <p className="muted ap-p ap-pubsum">{t('noChanges')}</p> : null}
          </Card>

          {template ? (
            <Card className="ap-card">
              <div className="card-head">
                <h2 className="h3">{t('versionsTitle')}</h2>
              </div>
              <ol className="ap-vers" data-testid="versions">
                {[...template.versions]
                  .sort((a, b) => b.version - a.version)
                  .map((v) => (
                    <li
                      key={v.id}
                      className={v.version === template.latestVersion ? 'cur' : undefined}
                      data-testid="version-item"
                    >
                      <span className="ap-ver-n">v{v.version}</span>
                      <div className="col" style={{ gap: 4 }}>
                        <span>
                          {v.version === template.latestVersion ? (
                            <Badge tone="dark">{t('currentVersion')}</Badge>
                          ) : null}{' '}
                          <span className="muted">{f.dateLong(v.createdAt)}</span>
                        </span>
                        <span className="muted">
                          {t('versionSteps', { count: v.definition.steps.length })}
                        </span>
                        {v.version !== template.latestVersion ? (
                          <div>
                            <Button
                              size="sm"
                              onClick={() => {
                                const restored = fromDefinition(v.definition);
                                setState(restored);
                                setOpen(new Set(restored.steps.map((s) => s.uid).slice(0, 1)));
                                setAttempted(false);
                                toast(t('restored', { version: v.version }), {
                                  tone: 'blue',
                                  icon: 'history',
                                });
                              }}
                            >
                              {t('restoreDraft')}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </li>
                  ))}
              </ol>
              <p className="muted ap-p ap-pubsum">{t('versionsNote')}</p>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
