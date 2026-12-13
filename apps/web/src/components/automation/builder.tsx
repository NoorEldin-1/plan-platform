'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Card, Field, Input, useConfirm, useToast } from '@plan/ui';
import {
  publishWorkflowAction,
  saveWorkflowAction,
  setWorkflowEnabledAction,
  validateWorkflowAction,
} from '../../app/(shell)/automation/actions';
import type { ActionInfo, Hook, ValidationIssue, WorkflowDetail } from '../../lib/api/automation';
import { NativeSelect } from '../approvals/controls';
import { WorkflowCanvas } from './canvas';
import { useAutomationError, useFormatAt } from './common';
import {
  TRIGGER_ID,
  addAction,
  addCondition,
  canMove,
  fromDefinition,
  moveStep,
  removeStep,
  stepOfIssue,
  stepsOf,
  toDefinition,
  type BuilderState,
} from './definition';
import { StepEditor } from './step-editor';
import { actionName, describeStep, issueLocation } from './step-label';

/**
 * The workflow builder (task 4.2). The draft is edited on a React Flow canvas or, equivalently and keyboard-only,
 * in the ordered step list; the selected step is edited in the side panel with a form generated from the action's
 * input schema. Saving stores the draft; Validate and Publish ask the API (which owns every rule); publishing
 * freezes an immutable version. Read-only for people without `automation.manage`.
 */
export function WorkflowBuilder({
  workflow,
  catalogue,
  hooks,
  canManage,
}: {
  workflow: WorkflowDetail;
  catalogue: ActionInfo[];
  hooks: Hook[];
  canManage: boolean;
}) {
  const t = useTranslations('automation');
  const formatAt = useFormatAt();
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const message = useAutomationError();

  const [state, setState] = useState<BuilderState>(() => fromDefinition(workflow.definition));
  const [name, setName] = useState(workflow.name);
  const [version, setVersion] = useState(workflow.version);
  const [published, setPublished] = useState(workflow.latestVersion);
  const [enabled, setEnabled] = useState(workflow.enabled);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(TRIGGER_ID);
  const [issues, setIssues] = useState<ValidationIssue[] | null>(null);
  const [newAction, setNewAction] = useState('');
  const [status, setStatus] = useState('');
  /** Fields whose text does not parse, with that text (`fieldKey` -> text). They block saving. */
  const [invalidFields, setInvalidFields] = useState<ReadonlyMap<string, string>>(new Map());
  const onFieldInvalid = (key: string, text: string | null) =>
    setInvalidFields((m) => {
      if (text === null ? !m.has(key) : m.get(key) === text) return m;
      const next = new Map(m);
      if (text === null) next.delete(key);
      else next.set(key, text);
      return next;
    });
  // Only fields of actions that still exist (with the same action type) count.
  const blocking = [...invalidFields.keys()]
    .map((k) => state.actions.find((a) => k.startsWith(`${a.id}:${a.key}:`)))
    .filter((a): a is (typeof state.actions)[number] => !!a);

  // Leaving the page with unsaved changes asks first (the browser's own prompt).
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // In-app navigation (any same-origin link: the toolbar, the breadcrumbs, the sidebar) asks first as well. The
  // capture listener runs before Next's Link handler, so a cancelled navigation never starts.
  useEffect(() => {
    if (!dirty) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
        return;
      const a = (e.target as Element | null)?.closest?.('a[href]');
      if (!(a instanceof HTMLAnchorElement) || a.target === '_blank' || a.hasAttribute('download'))
        return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search)
        return;
      e.preventDefault();
      e.stopPropagation();
      void confirm({
        title: t('builder.leaveTitle'),
        text: t('builder.leaveText'),
        confirmLabel: t('builder.leave'),
        danger: true,
      }).then((ok) => {
        if (ok) router.push(`${url.pathname}${url.search}${url.hash}`);
      });
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [dirty, confirm, router, t]);

  const steps = stepsOf(state);
  const step = steps.find((s) => s.id === selected) ?? steps[0]!;
  const invalid = useMemo(
    () =>
      new Set(
        (issues ?? []).map((i) => stepOfIssue(state, i.path)).filter((x): x is string => !!x),
      ),
    [issues, state],
  );
  const editable = canManage && !workflow.archived;

  const change = (next: BuilderState) => {
    setState(next);
    setDirty(true);
  };
  /** Announces a change to screen readers (the step list is the keyboard path). */
  const announce = (text: string) => setStatus(text);

  /** Saves the draft when it changed; resolves with the row version to send next, or null on failure. */
  async function save(): Promise<number | null> {
    if (blocking.length) {
      // Never save a value different from the one on screen.
      toast(t('builder.fieldErrors'), { tone: 'red', icon: 'alert' });
      setSelected(blocking[0]!.id);
      return null;
    }
    if (!dirty) return version;
    if (!name.trim()) {
      toast(t('builder.nameRequired'), { tone: 'red', icon: 'alert' });
      return null;
    }
    const r = await saveWorkflowAction(workflow.id, {
      expectedVersion: version,
      name: name.trim(),
      definition: toDefinition(state),
    });
    if (!r.ok) {
      toast(message(r.error), { tone: 'red', icon: 'alert' });
      return null;
    }
    setVersion(r.data.version);
    setDirty(false);
    return r.data.version;
  }

  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  const onSave = () =>
    run(async () => {
      if ((await save()) !== null) {
        toast(t('builder.saved'), { tone: 'green', icon: 'check' });
        router.refresh();
      }
    });

  const onValidate = () =>
    run(async () => {
      if ((await save()) === null) return;
      const r = await validateWorkflowAction(workflow.id);
      if (!r.ok) {
        toast(message(r.error), { tone: 'red', icon: 'alert' });
        return;
      }
      setIssues(r.data.issues);
      announce(
        r.data.valid ? t('builder.valid') : t('builder.invalid', { n: r.data.issues.length }),
      );
    });

  const onPublish = () =>
    run(async () => {
      // Ask first: cancelling leaves the draft exactly as it was (nothing is saved).
      const next = published + 1;
      const ok = await confirm({
        title: t('builder.publishTitle', { v: next }),
        text: t('builder.publishText', { v: next }),
        confirmLabel: t('builder.publish'),
      });
      if (!ok) return;
      const v = await save();
      if (v === null) return;
      const r = await publishWorkflowAction(workflow.id, v);
      if (!r.ok) {
        const details = r.error.details as { issues?: ValidationIssue[] } | undefined;
        if (details?.issues) {
          setIssues(details.issues);
          announce(t('builder.invalid', { n: details.issues.length }));
        }
        toast(message(r.error), { tone: 'red', icon: 'alert' });
        return;
      }
      setVersion(r.data.version);
      setPublished(r.data.latestVersion);
      setEnabled(r.data.enabled);
      setIssues([]);
      toast(t('builder.published', { v: r.data.latestVersion }), { tone: 'green', icon: 'check' });
      announce(t('builder.published', { v: r.data.latestVersion }));
      router.refresh();
    });

  const onToggle = () =>
    run(async () => {
      const v = await save();
      if (v === null) return;
      const r = await setWorkflowEnabledAction(workflow.id, v, !enabled);
      if (!r.ok) {
        toast(message(r.error), { tone: 'red', icon: 'alert' });
        return;
      }
      setVersion(r.data.version);
      setEnabled(r.data.enabled);
      toast(r.data.enabled ? t('builder.enabledToast') : t('builder.disabledToast'), {
        tone: 'green',
        icon: 'check',
      });
      router.refresh();
    });

  const select = (id: string) => setSelected(id);

  return (
    <div className="au-builder-page">
      <div className="au-toolbar" data-testid="builder-toolbar">
        <div className="row wrap au-badges">
          {workflow.archived ? <Badge tone="gray">{t('state.archived')}</Badge> : null}
          <Badge tone={published ? 'blue' : 'amber'} data-testid="published-version">
            {published ? t('builder.publishedV', { v: published }) : t('builder.neverPublished')}
          </Badge>
          <Badge tone={enabled ? 'green' : 'gray'} data-testid="enabled-state">
            {enabled ? t('state.enabled') : t('state.disabled')}
          </Badge>
          {dirty ? <Badge tone="amber">{t('builder.unsaved')}</Badge> : null}
        </div>
        <div className="row wrap">
          <Link className="btn" href={`/automation/${workflow.id}/runs`} data-testid="runs-link">
            {t('runs.title')}
          </Link>
          {editable ? (
            <>
              <Button onClick={() => void onSave()} disabled={busy} data-testid="save">
                {t('builder.save')}
              </Button>
              <Button onClick={() => void onValidate()} disabled={busy} data-testid="validate">
                {t('builder.validate')}
              </Button>
              <Button
                variant="dark"
                onClick={() => void onPublish()}
                disabled={busy}
                data-testid="publish"
              >
                {t('builder.publish')}
              </Button>
              {published ? (
                <Button
                  onClick={() => void onToggle()}
                  disabled={busy}
                  data-testid="toggle-enabled"
                >
                  {enabled ? t('builder.disable') : t('builder.enable')}
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      <div role="status" aria-live="polite" className="sr-only" data-testid="builder-status">
        {status}
      </div>

      {blocking.length ? (
        <div className="banner au-issues" role="alert" data-testid="field-errors">
          {t('builder.fieldErrors')}
        </div>
      ) : null}

      {issues && issues.length > 0 ? (
        <div className="banner au-issues" role="alert" data-testid="validation-issues">
          <div>
            <strong>{t('builder.issuesTitle')}</strong>
            <ul>
              {issues.map((i, n) => {
                const id = stepOfIssue(state, i.path);
                const where = issueLocation(t, i.path);
                return (
                  <li key={n} data-testid="validation-issue">
                    {id ? (
                      <button type="button" className="au-link" onClick={() => select(id)}>
                        {where}
                      </button>
                    ) : (
                      where
                    )}
                    {': '}
                    {t('builder.issueText')}
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      ) : issues ? (
        <div className="banner au-valid" data-testid="validation-ok">
          {t('builder.valid')}
        </div>
      ) : null}

      <div className="au-builder">
        <Card
          title={t('builder.canvasTitle')}
          sub={t('builder.canvasSub')}
          className="au-canvas-card"
        >
          <WorkflowCanvas
            state={state}
            hooks={hooks}
            selected={step.id}
            invalid={invalid}
            editable={editable}
            onSelect={select}
            onChange={change}
          />
        </Card>

        <div className="au-side">
          <Card title={t('builder.stepsTitle')} sub={t('builder.stepsSub')}>
            {editable ? (
              <Field label={t('builder.name')} required>
                <Input
                  value={name}
                  maxLength={120}
                  data-testid="builder-name"
                  onChange={(e) => {
                    setName(e.target.value);
                    setDirty(true);
                  }}
                />
              </Field>
            ) : null}
            <ol className="au-steps" data-testid="step-list" aria-label={t('builder.stepsTitle')}>
              {steps.map((s) => {
                const d = describeStep(t, state, s, hooks, formatAt);
                const active = s.id === step.id;
                return (
                  <li
                    key={s.id}
                    className="au-step"
                    data-kind={s.kind}
                    data-active={active || undefined}
                    data-invalid={invalid.has(s.id) || undefined}
                    data-testid="step"
                  >
                    <button
                      type="button"
                      className="au-step-main"
                      aria-pressed={active}
                      onClick={() => select(s.id)}
                    >
                      <span className="au-step-title">{d.title}</span>
                      <span className="au-step-sum">{d.summary}</span>
                    </button>
                    {editable && s.kind !== 'trigger' ? (
                      <span className="au-step-tools">
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t('builder.moveUp', { step: d.title })}
                          disabled={!canMove(state, s.id, -1)}
                          onClick={() => {
                            change(moveStep(state, s.id, -1));
                            announce(t('builder.moved', { step: d.title }));
                          }}
                        >
                          ↑
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t('builder.moveDown', { step: d.title })}
                          disabled={!canMove(state, s.id, 1)}
                          onClick={() => {
                            change(moveStep(state, s.id, 1));
                            announce(t('builder.moved', { step: d.title }));
                          }}
                        >
                          ↓
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t('builder.remove', { step: d.title })}
                          onClick={() => {
                            change(removeStep(state, s.id));
                            setSelected(TRIGGER_ID);
                            announce(t('builder.removed', { step: d.title }));
                          }}
                        >
                          ✕
                        </Button>
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ol>
            {editable ? (
              <div className="au-add">
                <Button
                  size="sm"
                  data-testid="add-condition"
                  onClick={() => {
                    const r = addCondition(state);
                    change(r.state);
                    setSelected(r.id);
                    announce(t('builder.added', { step: t('builder.condition') }));
                  }}
                >
                  {t('builder.addCondition')}
                </Button>
                <div className="au-add-action">
                  <Field label={t('builder.newAction')}>
                    <NativeSelect
                      value={newAction}
                      testId="new-action-key"
                      placeholder={t('builder.choose')}
                      options={catalogue.map((a) => ({
                        value: a.key,
                        label: actionName(t, a.key),
                      }))}
                      onChange={setNewAction}
                    />
                  </Field>
                  <Button
                    size="sm"
                    data-testid="add-action"
                    disabled={!newAction}
                    onClick={() => {
                      const r = addAction(state, newAction);
                      change(r.state);
                      setSelected(r.id);
                      setNewAction('');
                      announce(t('builder.added', { step: actionName(t, newAction) }));
                    }}
                  >
                    {t('builder.addAction')}
                  </Button>
                </div>
              </div>
            ) : null}
          </Card>

          <Card
            title={describeStep(t, state, step, hooks, formatAt).title}
            sub={t('builder.editorSub')}
            data-testid="step-editor"
          >
            <StepEditor
              invalidFields={invalidFields}
              onFieldInvalid={onFieldInvalid}
              state={state}
              step={step}
              hooks={hooks}
              catalogue={catalogue}
              disabled={!editable}
              onChange={change}
            />
          </Card>
        </div>
      </div>
    </div>
  );
}
