'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { Button, Field, Textarea, useToast } from '@plan/ui';
import { saveDailyReportAction } from '../../app/(shell)/me/report/actions';
import type { DailyReport, MyDailyReport } from '../../lib/api/daily-reports';
import { Select } from '../controls';
import './daily-report.css';

const KNOWN_ERRORS = [
  'STALE_VERSION',
  'DAILY_REPORT_DAY_CLOSED',
  'DAILY_REPORT_EMPTY',
  'DAILY_REPORT_ALREADY_SUBMITTED',
  'FORBIDDEN',
  'VALIDATION_FAILED',
];

/** Known API error codes get a localized message; anything else falls back to the generic one. */
export function useReportErrorText() {
  const t = useTranslations('dailyReport.errors');
  return (code: string): string => (KNOWN_ERRORS.includes(code) ? t(code) : t('generic'));
}

const split = (minutes: number | null | undefined): { h: string; m: string } =>
  minutes === null || minutes === undefined
    ? { h: '', m: '' }
    : { h: String(Math.floor(minutes / 60)), m: String(minutes % 60) };

/**
 * The daily report form (reference `reportModal`): what was done, tomorrow's plan, time logged and whether
 * something is blocking. "Save draft" keeps it private; "Submit report" sends it to the manager's view.
 */
export function DailyReportForm({
  date,
  initial,
  editable = true,
  onSaved,
  onCancel,
}: {
  date: string;
  initial: DailyReport | null;
  editable?: boolean;
  onSaved?: (next: MyDailyReport) => void;
  onCancel?: () => void;
}) {
  const t = useTranslations('dailyReport');
  const err = useReportErrorText();
  const toast = useToast();
  const router = useRouter();
  const [accomplished, setAccomplished] = useState(initial?.accomplished ?? '');
  const [planNext, setPlanNext] = useState(initial?.planNext ?? '');
  const [time, setTime] = useState(split(initial?.minutesLogged));
  const [blocker, setBlocker] = useState(initial?.hasBlocker ? 'some' : 'none');
  const [version, setVersion] = useState<number | undefined>(initial?.version);
  const [submitted, setSubmitted] = useState(initial?.status === 'submitted');
  const [busy, setBusy] = useState<'draft' | 'submit' | null>(null);
  const [showError, setShowError] = useState(false);

  const missing = accomplished.trim() === '';

  async function save(submit: boolean) {
    if (submit && missing) {
      setShowError(true);
      return;
    }
    setBusy(submit ? 'submit' : 'draft');
    const hours = time.h.trim() === '' ? null : Number(time.h);
    const mins = time.m.trim() === '' ? null : Number(time.m);
    const total =
      hours === null && mins === null
        ? null
        : Math.min(1440, Math.max(0, Math.round((hours ?? 0) * 60 + (mins ?? 0))));
    const res = await saveDailyReportAction({
      date,
      accomplished: accomplished.trim(),
      planNext: planNext.trim() === '' ? null : planNext.trim(),
      minutesLogged: Number.isFinite(total) ? total : null,
      hasBlocker: blocker === 'some',
      submit,
      ...(version !== undefined ? { expectedVersion: version } : {}),
    });
    setBusy(null);
    if (!res.ok) {
      toast(err(res.error.code), { tone: 'amber', icon: 'alert' });
      if (res.error.code === 'STALE_VERSION') router.refresh();
      return;
    }
    setVersion(res.data.report?.version);
    setSubmitted(res.data.report?.status === 'submitted');
    toast(submit ? t('submitted') : t('draftSaved'), { tone: 'green', icon: 'check' });
    router.refresh();
    onSaved?.(res.data);
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void save(true);
  }

  return (
    <form className="dr-form" onSubmit={onSubmit} noValidate data-testid="daily-report-form">
      <Field
        label={t('fields.accomplished')}
        required
        error={showError && missing ? t('errors.accomplishedRequired') : undefined}
      >
        <Textarea
          name="accomplished"
          rows={4}
          maxLength={4000}
          value={accomplished}
          disabled={!editable}
          onChange={(e) => setAccomplished(e.target.value)}
          data-testid="dr-accomplished"
        />
      </Field>
      <Field label={t('fields.planNext')}>
        <Textarea
          name="planNext"
          rows={3}
          maxLength={4000}
          value={planNext}
          disabled={!editable}
          onChange={(e) => setPlanNext(e.target.value)}
          data-testid="dr-plan"
        />
      </Field>
      <div className="dr-grid">
        <fieldset className="dr-time">
          <legend className="label">{t('fields.timeLogged')}</legend>
          <div className="row" style={{ gap: 8 }}>
            <label className="dr-unit">
              <input
                className="input"
                type="number"
                inputMode="numeric"
                min={0}
                max={24}
                step={1}
                value={time.h}
                disabled={!editable}
                onChange={(e) => setTime({ ...time, h: e.target.value })}
                aria-label={t('fields.hours')}
                data-testid="dr-hours"
              />
              <span className="muted">{t('fields.hoursShort')}</span>
            </label>
            <label className="dr-unit">
              <input
                className="input"
                type="number"
                inputMode="numeric"
                min={0}
                max={59}
                step={1}
                value={time.m}
                disabled={!editable}
                onChange={(e) => setTime({ ...time, m: e.target.value })}
                aria-label={t('fields.minutes')}
                data-testid="dr-minutes"
              />
              <span className="muted">{t('fields.minutesShort')}</span>
            </label>
          </div>
        </fieldset>
        <Field label={t('fields.blockers')}>
          <Select
            name="blockers"
            value={blocker}
            onChange={(v) => setBlocker(v)}
            disabled={!editable}
            options={[
              { value: 'none', label: t('blockers.none') },
              { value: 'some', label: t('blockers.some') },
            ]}
          />
        </Field>
      </div>
      {blocker === 'some' ? <p className="hint">{t('blockerHint')}</p> : null}
      {editable ? (
        <div className="row wrap" style={{ gap: 8 }}>
          {onCancel ? <Button onClick={onCancel}>{t('cancel')}</Button> : null}
          {submitted ? null : (
            <Button
              onClick={() => void save(false)}
              loading={busy === 'draft'}
              disabled={busy !== null}
              data-testid="dr-save-draft"
            >
              {t('saveDraft')}
            </Button>
          )}
          <Button
            type="submit"
            variant="dark"
            icon="send"
            loading={busy === 'submit'}
            disabled={busy !== null}
            data-testid="dr-submit"
          >
            {submitted ? t('updateReport') : t('submit')}
          </Button>
        </div>
      ) : (
        <p className="hint" role="status">
          {t('closed')}
        </p>
      )}
    </form>
  );
}
