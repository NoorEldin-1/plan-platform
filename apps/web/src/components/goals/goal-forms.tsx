'use client';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Badge, Button, useToast } from '@plan/ui';
import {
  addKeyResultAction,
  checkInAction,
  createObjectiveAction,
  listCheckInsAction,
  setObjectiveStatusAction,
} from '../../app/(shell)/goals/actions';
import {
  CONFIDENCES,
  type CheckIn,
  type Confidence,
  type ObjectiveStatus,
} from '../../lib/api/goals';
import { useFormat } from '../../lib/use-format';
import './goals.css';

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

export function CreateObjectiveForm({
  departments,
}: {
  departments: { id: string; name: string }[];
}) {
  const t = useTranslations('goals');
  const toast = useToast();
  const router = useRouter();
  const err = useErrorText();
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    setBusy(true);
    const res = await createObjectiveAction({
      title: String(fd.get('title') ?? '').trim(),
      description: String(fd.get('description') ?? '').trim() || null,
      departmentId: String(fd.get('departmentId') ?? '') || null,
      periodStart: String(fd.get('periodStart') ?? ''),
      periodEnd: String(fd.get('periodEnd') ?? ''),
    });
    setBusy(false);
    if (!res.ok) {
      toast(err(res.error.code), { tone: 'amber', icon: 'alert' });
      return;
    }
    form.reset();
    router.push(`/goals/${res.data.id}`);
  }

  return (
    <form className="gl-form" onSubmit={(e) => void onSubmit(e)} data-testid="create-objective">
      <h2 className="h3">{t('newObjective')}</h2>
      <div>
        <label className="label" htmlFor="gl-title">
          {t('fields.title')}
        </label>
        <input id="gl-title" name="title" className="input" required maxLength={200} />
      </div>
      <div>
        <label className="label" htmlFor="gl-desc">
          {t('fields.description')}
        </label>
        <textarea id="gl-desc" name="description" className="input" rows={2} maxLength={4000} />
      </div>
      <div className="gl-grid2">
        <div>
          <label className="label" htmlFor="gl-start">
            {t('fields.periodStart')}
          </label>
          <input id="gl-start" name="periodStart" type="date" className="input" required />
        </div>
        <div>
          <label className="label" htmlFor="gl-end">
            {t('fields.periodEnd')}
          </label>
          <input id="gl-end" name="periodEnd" type="date" className="input" required />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="gl-dept">
          {t('fields.department')}
        </label>
        <select id="gl-dept" name="departmentId" className="input" defaultValue="">
          <option value="">{t('wholeOrganization')}</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </div>
      <div>
        <Button type="submit" variant="dark" loading={busy}>
          {t('create')}
        </Button>
      </div>
    </form>
  );
}

export function ObjectiveActions({
  id,
  version,
  status,
  keyResultCount,
}: {
  id: string;
  version: number;
  status: ObjectiveStatus;
  keyResultCount: number;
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
          disabled={busy || keyResultCount === 0}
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
    form.reset();
    router.refresh();
  }

  return (
    <form className="gl-form" onSubmit={(e) => void onSubmit(e)} data-testid="add-key-result">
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
          <select id="kr-unit" name="unit" className="input" defaultValue="number">
            <option value="number">{t('units.number')}</option>
            <option value="percent">{t('units.percent')}</option>
            <option value="currency">{t('units.currency')}</option>
          </select>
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
    form.reset();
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
      <form className="gl-check" onSubmit={(e) => void onSubmit(e)}>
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
          <select
            id={`ci-c-${keyResultId}`}
            name="confidence"
            className="input"
            defaultValue="on_track"
          >
            {CONFIDENCES.map((c) => (
              <option key={c} value={c}>
                {t(`confidence.${c}`)}
              </option>
            ))}
          </select>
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
