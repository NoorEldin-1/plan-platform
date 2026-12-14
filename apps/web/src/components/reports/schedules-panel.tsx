'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { Badge, Button, Card, useToast } from '@plan/ui';
import { createScheduleAction, setScheduleActiveAction } from '../../app/(shell)/reports/actions';
import { WINDOWS, type ReportType, type ReportWindow, type Schedule } from '../../lib/api/reports';
import { useFormat } from '../../lib/use-format';
import { Select } from '../controls';

const CADENCES = ['daily', 'weekly', 'monthly'] as const;

/** Scheduled reports: each run re-evaluates every recipient's access, so losing access means receiving nothing. */
export function SchedulesPanel({
  schedules,
  members,
  type,
  brands,
  defaultBrandId,
}: {
  schedules: Schedule[];
  members: { id: string; label: string }[];
  type: ReportType;
  /** Brands to choose from (campaign reports only). */
  brands: { id: string; label: string }[];
  defaultBrandId?: string | undefined;
}) {
  const t = useTranslations('reports.schedules');
  const tr = useTranslations('reports');
  const f = useFormat();
  const toast = useToast();
  const router = useRouter();
  const [pending, run] = useTransition();
  const [name, setName] = useState('');
  const [window, setWindow] = useState<ReportWindow>('last_7_days');
  const [cadence, setCadence] = useState<(typeof CADENCES)[number]>('weekly');
  const [hour, setHour] = useState(8);
  const [weekday, setWeekday] = useState(1);
  const [dayOfMonth, setDayOfMonth] = useState(1);
  const [chosen, setChosen] = useState<string[]>([]);
  const [brandId, setBrandId] = useState(defaultBrandId ?? '');
  const [error, setError] = useState('');

  const create = (event: React.FormEvent): void => {
    event.preventDefault();
    setError('');
    if (!name.trim() || chosen.length === 0) {
      setError(t('recipientsHelp'));
      return;
    }
    run(async () => {
      const r = await createScheduleAction({
        name: name.trim(),
        type,
        ...(type === 'campaigns_overview' && brandId ? { brandId } : {}),
        window,
        cadence,
        hour,
        ...(cadence === 'weekly' ? { weekday } : {}),
        ...(cadence === 'monthly' ? { dayOfMonth } : {}),
        recipientMembershipIds: chosen,
      });
      if (!r.ok) {
        setError(
          t(`errors.${r.error.code === 'REPORT_RECIPIENT_INVALID' ? r.error.code : 'default'}`),
        );
        return;
      }
      toast(t('created'), { tone: 'green', icon: 'check' });
      setName('');
      setChosen([]);
      router.refresh();
    });
  };

  const toggle = (s: Schedule): void =>
    run(async () => {
      const r = await setScheduleActiveAction(s.id, !s.active);
      if (!r.ok) {
        toast(t('errors.default'), { tone: 'red', icon: 'alert' });
        return;
      }
      toast(t('updated'), { tone: 'green', icon: 'check' });
      router.refresh();
    });

  return (
    <Card title={t('title')} sub={t('sub')} data-testid="schedules">
      {schedules.length === 0 ? (
        <p className="muted">{t('empty')}</p>
      ) : (
        <ul className="rp-list" aria-label={t('list')}>
          {schedules.map((s) => (
            <li key={s.id} className="rp-item" data-testid="schedule-item">
              <div className="rp-meta">
                <strong>{s.name}</strong>
                <span className="muted">
                  {tr(`types.${s.type}`)} · {t(`cadences.${s.cadence}`)} ·{' '}
                  {t(`windows.${s.params.window ?? 'last_7_days'}`)}
                </span>
                {s.active ? (
                  <span className="muted">
                    {t('nextRun', {
                      at: new Intl.DateTimeFormat(f.intlLocale, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      }).format(new Date(s.nextRunAt)),
                    })}
                  </span>
                ) : null}
              </div>
              <div className="row wrap">
                <Badge tone={s.active ? 'green' : 'amber'}>
                  {s.active ? t('active') : t('paused')}
                </Badge>
                <Button size="sm" onClick={() => toggle(s)} disabled={pending}>
                  {s.active ? t('pause') : t('resume')}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form
        className="rp-form"
        onSubmit={create}
        aria-label={t('create')}
        data-testid="schedule-form"
      >
        <label className="rp-full">
          <span>{t('name')}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        </label>
        {type === 'campaigns_overview' && brands.length ? (
          <label>
            <span>{t('brand')}</span>
            <Select
              value={brandId}
              onChange={setBrandId}
              testId="schedule-brand"
              emptyOption={tr('filters.all')}
              options={brands.map((b) => ({ value: b.id, label: b.label }))}
            />
          </label>
        ) : null}
        <label>
          <span>{t('window')}</span>
          <Select
            value={window}
            onChange={(v) => setWindow(v as ReportWindow)}
            options={WINDOWS.map((w) => ({ value: w, label: t(`windows.${w}`) }))}
          />
        </label>
        <label>
          <span>{t('cadence')}</span>
          <Select
            value={cadence}
            onChange={(v) => setCadence(v as typeof cadence)}
            options={CADENCES.map((c) => ({ value: c, label: t(`cadences.${c}`) }))}
          />
        </label>
        {cadence === 'weekly' ? (
          <label>
            <span>{t('weekday')}</span>
            <Select
              value={String(weekday)}
              onChange={(v) => setWeekday(Number(v))}
              options={[1, 2, 3, 4, 5, 6, 7].map((d) => ({
                value: String(d),
                label: t(`weekdays.${d}`),
              }))}
            />
          </label>
        ) : null}
        {cadence === 'monthly' ? (
          <label>
            <span>{t('dayOfMonth')}</span>
            <Select
              value={String(dayOfMonth)}
              onChange={(v) => setDayOfMonth(Number(v))}
              options={Array.from({ length: 28 }, (_, i) => i + 1).map((d) => ({
                value: String(d),
                label: f.num(d),
              }))}
            />
          </label>
        ) : null}
        <label>
          <span>{t('hour')}</span>
          <Select
            value={String(hour)}
            onChange={(v) => setHour(Number(v))}
            options={Array.from({ length: 24 }, (_, h) => h).map((h) => ({
              value: String(h),
              label: `${f.num(h, { minimumIntegerDigits: 2 })}:00`,
            }))}
          />
        </label>
        <fieldset>
          <legend>{t('recipients')}</legend>
          {members.map((m) => (
            <label key={m.id} className="rp-check">
              <input
                type="checkbox"
                checked={chosen.includes(m.id)}
                onChange={(e) =>
                  setChosen((cur) =>
                    e.target.checked ? [...cur, m.id] : cur.filter((x) => x !== m.id),
                  )
                }
              />
              <span>{m.label}</span>
            </label>
          ))}
        </fieldset>
        {error ? (
          <p className="rp-full" role="alert" data-testid="schedule-error">
            {error}
          </p>
        ) : null}
        <div className="rp-full">
          <Button type="submit" variant="dark" disabled={pending} data-testid="schedule-create">
            {t('create')}
          </Button>
        </div>
      </form>
    </Card>
  );
}
