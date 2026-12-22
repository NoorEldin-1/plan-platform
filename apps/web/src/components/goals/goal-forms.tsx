'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Badge, Button, Field, Input, Textarea, useToast } from '@plan/ui';
import {
  addKeyResultAction,
  checkInAction,
  createObjectiveAction,
  listCheckInsAction,
  setObjectiveStatusAction,
  updateKeyResultAction,
  updateObjectiveAction,
} from '../../app/(shell)/goals/actions';
import {
  CONFIDENCES,
  type CheckIn,
  type Confidence,
  type KeyResult,
  type Objective,
  type ObjectiveStatus,
} from '../../lib/api/goals';
import { useFormat } from '../../lib/use-format';
import './goals.css';
import { DatePicker, Select } from '../controls';
import { FormModal } from '../organization/form-modal';

/** Known API error codes get a localized message; anything else falls back to the generic one. */
function useErrorText() {
  const t = useTranslations('goals.errors');
  return (code: string): string => {
    const known = [
      'STALE_VERSION',
      'OBJECTIVE_CLOSED',
      'OBJECTIVE_NOT_ACTIVE',
      'OBJECTIVE_NEEDS_KEY_RESULT',
      'OBJECTIVE_CYCLE',
      'FORBIDDEN',
      'REFERENCE_INVALID',
      'VALIDATION_FAILED',
    ];
    return known.includes(code) ? t(code) : t('generic');
  };
}

const num = (v: string): number => Number(v.trim());

export interface Option {
  id: string;
  label: string;
}

/** Create or edit a goal: what, when, for whom, which bigger goal it supports and the projects that deliver it. */
function ObjectiveModal({
  departments,
  projects,
  parents,
  objective,
  onClose,
}: {
  departments: Option[];
  projects: Option[];
  parents: Option[];
  objective?: Objective;
  onClose: () => void;
}) {
  const t = useTranslations('goals');
  const router = useRouter();
  const err = useErrorText();
  const [title, setTitle] = useState(objective?.title ?? '');
  const [description, setDescription] = useState(objective?.description ?? '');
  const [start, setStart] = useState(objective?.periodStart ?? '');
  const [end, setEnd] = useState(objective?.periodEnd ?? '');
  const [department, setDepartment] = useState(objective?.department?.id ?? '');
  const [parent, setParent] = useState(objective?.parentObjectiveId ?? '');
  const [linked, setLinked] = useState<string[]>(objective?.projects.map((p) => p.id) ?? []);
  const datesOk = !start || !end || start <= end;
  const label = (id: string) =>
    projects.find((p) => p.id === id)?.label ??
    objective?.projects.find((p) => p.id === id)?.title ??
    id;

  async function submit(): Promise<string | null> {
    const body = {
      title: title.trim(),
      description: description.trim() || null,
      parentObjectiveId: parent || null,
      periodStart: start,
      periodEnd: end,
      projectIds: linked,
    };
    const res = objective
      ? await updateObjectiveAction(objective.id, { ...body, expectedVersion: objective.version })
      : await createObjectiveAction({ ...body, departmentId: department || null });
    if (!res.ok) return err(res.error.code);
    if (objective) router.refresh();
    else router.push(`/goals/${res.data.id}`);
    return null;
  }

  return (
    <FormModal
      title={objective ? t('editObjective') : t('newObjective')}
      submitLabel={objective ? t('save') : t('create')}
      valid={title.trim().length > 0 && start !== '' && end !== '' && datesOk}
      width="560px"
      onClose={onClose}
      onSubmit={submit}
    >
      <Field label={t('fields.title')} required>
        <Input
          id="gl-title"
          autoFocus
          maxLength={200}
          value={title}
          placeholder={t('titleExample')}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label={t('fields.description')}>
        <Textarea
          rows={2}
          maxLength={4000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <div className="gl-grid2">
        <Field label={t('fields.periodStart')} required>
          <DatePicker id="gl-start" value={start} clearable={false} onChange={setStart} />
        </Field>
        <Field
          label={t('fields.periodEnd')}
          required
          {...(datesOk ? {} : { error: t('datesOrder') })}
        >
          <DatePicker id="gl-end" value={end} clearable={false} onChange={setEnd} />
        </Field>
      </div>
      {objective ? null : (
        <Field label={t('fields.department')}>
          <Select
            value={department}
            emptyOption={t('wholeOrganization')}
            options={departments.map((d) => ({ value: d.id, label: d.label }))}
            onChange={setDepartment}
          />
        </Field>
      )}
      {parents.length > 0 ? (
        <Field label={t('fields.parent')}>
          <Select
            value={parent}
            emptyOption={t('noParent')}
            options={parents.map((p) => ({ value: p.id, label: p.label }))}
            onChange={setParent}
          />
        </Field>
      ) : null}
      <Field label={t('fields.projects')} hint={t('projectsHint')}>
        <Select
          value=""
          placeholder={t('addProject')}
          testId="goal-projects"
          options={projects
            .filter((p) => !linked.includes(p.id))
            .map((p) => ({ value: p.id, label: p.label }))}
          onChange={(id) => (id ? setLinked((cur) => [...cur, id]) : undefined)}
        />
      </Field>
      {linked.length > 0 ? (
        <ul className="gl-chips">
          {linked.map((id) => (
            <li key={id}>
              <span dir="auto">{label(id)}</span>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon="x"
                aria-label={t('removeProject', { name: label(id) })}
                onClick={() => setLinked((cur) => cur.filter((x) => x !== id))}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </FormModal>
  );
}

export function ObjectiveButton(props: Omit<Parameters<typeof ObjectiveModal>[0], 'onClose'>) {
  const t = useTranslations('goals');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={props.objective ? 'default' : 'dark'}
        icon={props.objective ? 'edit' : 'plus'}
        data-testid={props.objective ? 'edit-objective' : 'new-objective'}
        onClick={() => setOpen(true)}
      >
        {props.objective ? t('edit') : t('newObjective')}
      </Button>
      {open ? <ObjectiveModal {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** Rename a key result or move its target. */
export function EditKeyResult({ kr }: { kr: KeyResult }) {
  const t = useTranslations('goals');
  const router = useRouter();
  const err = useErrorText();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(kr.title);
  const [target, setTarget] = useState(String(Number(kr.targetValue)));

  async function submit(): Promise<string | null> {
    const res = await updateKeyResultAction(kr.id, {
      expectedVersion: kr.version,
      title: title.trim(),
      targetValue: num(target),
    });
    if (!res.ok) return err(res.error.code);
    router.refresh();
    return null;
  }

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {t('edit')}
      </Button>
      {open ? (
        <FormModal
          title={t('editKeyResult')}
          submitLabel={t('save')}
          valid={title.trim() !== '' && target.trim() !== '' && Number.isFinite(num(target))}
          onClose={() => setOpen(false)}
          onSubmit={submit}
        >
          <Field label={t('fields.title')} required>
            <Input maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label={t('fields.target')} required>
            <Input
              type="number"
              step="any"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            />
          </Field>
        </FormModal>
      ) : null}
    </>
  );
}

export function ObjectiveActions({
  id,
  version,
  status,
  measurable,
}: {
  id: string;
  version: number;
  status: ObjectiveStatus;
  /** It has a key result or a linked project. */
  measurable: boolean;
}) {
  const t = useTranslations('goals');
  const toast = useToast();
  const router = useRouter();
  const err = useErrorText();
  const [busy, setBusy] = useState(false);

  async function move(to: ObjectiveStatus) {
    setBusy(true);
    const res = await setObjectiveStatusAction(id, version, to);
    setBusy(false);
    if (!res.ok) toast(err(res.error.code), { tone: 'amber', icon: 'alert' });
    else router.refresh();
  }
  if (status === 'closed') return null;
  return (
    <div className="row wrap gap-sm">
      {status === 'draft' ? (
        <Button
          variant="dark"
          disabled={busy || !measurable}
          onClick={() => void move('active')}
          data-testid="activate"
        >
          {t('activate')}
        </Button>
      ) : null}
      <Button disabled={busy} onClick={() => void move('closed')} data-testid="close-objective">
        {t('close')}
      </Button>
    </div>
  );
}

export function AddKeyResultForm({ objectiveId }: { objectiveId: string }) {
  const t = useTranslations('goals');
  const toast = useToast();
  const router = useRouter();
  const err = useErrorText();
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    setBusy(true);
    const res = await addKeyResultAction(objectiveId, {
      title: String(fd.get('title') ?? '').trim(),
      unit: String(fd.get('unit') ?? 'number'),
      startValue: num(String(fd.get('startValue') ?? '0')),
      targetValue: num(String(fd.get('targetValue') ?? '0')),
    });
    setBusy(false);
    if (!res.ok) {
      toast(err(res.error.code), { tone: 'amber', icon: 'alert' });
      return;
    }
    setFormKey((k) => k + 1);
    router.refresh();
  }

  return (
    <form
      key={formKey}
      className="gl-form"
      onSubmit={(e) => void onSubmit(e)}
      data-testid="add-key-result"
    >
      <h3 className="h3">{t('addKeyResult')}</h3>
      <div>
        <label className="label" htmlFor="kr-title">
          {t('fields.title')}
        </label>
        <input id="kr-title" name="title" className="input" required maxLength={200} />
      </div>
      <div className="gl-grid2">
        <div>
          <label className="label" htmlFor="kr-start">
            {t('fields.start')}
          </label>
          <input
            id="kr-start"
            name="startValue"
            type="number"
            step="any"
            className="input"
            defaultValue={0}
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="kr-target">
            {t('fields.target')}
          </label>
          <input
            id="kr-target"
            name="targetValue"
            type="number"
            step="any"
            className="input"
            required
          />
        </div>
        <div>
          <label className="label" htmlFor="kr-unit">
            {t('fields.unit')}
          </label>
          <Select
            id="kr-unit"
            name="unit"
            defaultValue="number"
            options={[
              { value: 'number', label: t('units.number') },
              { value: 'percent', label: t('units.percent') },
              { value: 'currency', label: t('units.currency') },
            ]}
          />
        </div>
      </div>
      <div>
        <Button type="submit" loading={busy}>
          {t('add')}
        </Button>
      </div>
    </form>
  );
}

export function CheckInForm({ keyResultId, current }: { keyResultId: string; current: string }) {
  const t = useTranslations('goals');
  const toast = useToast();
  const router = useRouter();
  const err = useErrorText();
  const f = useFormat();
  const [busy, setBusy] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [history, setHistory] = useState<CheckIn[] | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    setBusy(true);
    const res = await checkInAction(keyResultId, {
      value: num(String(fd.get('value') ?? '')),
      confidence: String(fd.get('confidence') ?? 'on_track') as Confidence,
      note: String(fd.get('note') ?? '').trim() || null,
    });
    setBusy(false);
    if (!res.ok) {
      toast(err(res.error.code), { tone: 'amber', icon: 'alert' });
      return;
    }
    toast(t('checkedIn'), { tone: 'green', icon: 'check' });
    setFormKey((k) => k + 1);
    setHistory(null);
    router.refresh();
  }

  async function showHistory() {
    const res = await listCheckInsAction(keyResultId);
    if (res.ok) setHistory(res.data.items);
    else toast(err(res.error.code), { tone: 'amber', icon: 'alert' });
  }

  return (
    <div className="stack" data-testid="check-in">
      <form key={formKey} className="gl-check" onSubmit={(e) => void onSubmit(e)}>
        <div>
          <label className="label" htmlFor={`ci-v-${keyResultId}`}>
            {t('fields.value')}
          </label>
          <input
            id={`ci-v-${keyResultId}`}
            name="value"
            type="number"
            step="any"
            className="input"
            required
            defaultValue={Number(current)}
          />
        </div>
        <div>
          <label className="label" htmlFor={`ci-c-${keyResultId}`}>
            {t('fields.confidence')}
          </label>
          <Select
            id={`ci-c-${keyResultId}`}
            name="confidence"
            defaultValue="on_track"
            options={CONFIDENCES.map((c) => ({ value: c, label: t(`confidence.${c}`) }))}
          />
        </div>
        <div>
          <label className="label" htmlFor={`ci-n-${keyResultId}`}>
            {t('fields.note')}
          </label>
          <input id={`ci-n-${keyResultId}`} name="note" className="input" maxLength={2000} />
        </div>
        <div className="row gap-sm">
          <Button type="submit" size="sm" variant="dark" loading={busy}>
            {t('checkIn')}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void showHistory()}>
            {t('history')}
          </Button>
        </div>
      </form>
      {history ? (
        history.length ? (
          <ul className="gl-list" aria-label={t('history')}>
            {history.map((c) => (
              <li key={c.id} className="muted">
                <Badge
                  tone={
                    c.confidence === 'on_track'
                      ? 'green'
                      : c.confidence === 'at_risk'
                        ? 'amber'
                        : 'red'
                  }
                >
                  {t(`confidence.${c.confidence}`)}
                </Badge>{' '}
                {f.num(Number(c.value))} · {c.author.displayName} · {f.dateLong(c.createdAt)}
                {c.note ? (
                  <>
                    {' '}
                    · <span dir="auto">{c.note}</span>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">{t('noCheckIns')}</p>
        )
      ) : null}
    </div>
  );
}
