'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { Badge, Button, Card, EmptyState, Field, Input, useToast } from '@plan/ui';
import {
  createHolidayAction,
  createScheduleAction,
  deleteHolidayAction,
  deleteScheduleAction,
  makeDefaultScheduleAction,
} from '../../app/(shell)/organization/schedules/actions';
import type { Holiday, WorkSchedule } from '../../lib/api/capacity';
import { NativeSelect } from '../approvals/controls';
import { useFormat } from '../../lib/use-format';
import { buildDays, formatTime, weeklyMinutes } from './schedules-logic';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** Work schedules and holidays (task 3.10). Everybody can read them; the forms need `workload.manage`. */
export function SchedulesView({
  schedules,
  holidays,
  canManage,
}: {
  schedules: WorkSchedule[];
  holidays: Holiday[];
  canManage: boolean;
}) {
  const t = useTranslations('schedules');
  const f = useFormat();
  const router = useRouter();
  const toast = useToast();
  const [pending, run] = useTransition();
  const [name, setName] = useState('');
  const [zone, setZone] = useState('UTC');
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('17:00');
  const [brk, setBrk] = useState('60');
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [hDate, setHDate] = useState('');
  const [hName, setHName] = useState('');
  const [hSchedule, setHSchedule] = useState('');
  const byId = new Map(schedules.map((s) => [s.id, s]));

  const errorText = (code: string): string =>
    ['SCHEDULE_IS_DEFAULT', 'SCHEDULE_IN_USE', 'CAPACITY_DUPLICATE', 'STALE_VERSION'].includes(code)
      ? t(`errors.${code}`)
      : t('errors.generic');

  function act(
    fn: () => Promise<{ ok: true } | { ok: false; error: { code: string } }>,
    ok: string,
    after?: () => void,
  ) {
    run(async () => {
      const res = await fn();
      if (res.ok) {
        toast(ok, { tone: 'green', icon: 'check' });
        after?.();
        router.refresh();
      } else toast(errorText(res.error.code), { tone: 'red', icon: 'alert' });
    });
  }

  function submitSchedule(e: React.FormEvent) {
    e.preventDefault();
    const built = buildDays(days, start, end, Number(brk));
    if (!built || !name.trim()) {
      toast(t('errors.invalidShift'), { tone: 'red', icon: 'alert' });
      return;
    }
    act(
      () => createScheduleAction({ name: name.trim(), timeZone: zone.trim(), days: built }),
      t('created'),
      () => setName(''),
    );
  }

  return (
    <div className="wl-page" data-testid="schedules">
      <Card title={t('list.title')} sub={t('list.sub')}>
        {schedules.length === 0 ? (
          <EmptyState
            icon="calendar"
            title={t('list.emptyTitle')}
            description={t('list.emptyText')}
          />
        ) : (
          <ul className="wl-list" data-testid="schedule-list">
            {schedules.map((s) => (
              <li key={s.id} data-testid={`schedule-${s.name}`}>
                <strong>{s.name}</strong>{' '}
                {s.isDefault ? <Badge tone="green">{t('list.default')}</Badge> : null}
                <div className="muted">
                  {t('list.summary', {
                    zone: s.timeZone,
                    days: f.num(s.days.length),
                    hours: f.mins(weeklyMinutes(s.days)),
                  })}
                  {s.days[0]
                    ? ` - ${formatTime(s.days[0].startMinute)} / ${formatTime(s.days[0].endMinute)}`
                    : ''}
                </div>
                {canManage ? (
                  <div className="row wrap">
                    {!s.isDefault ? (
                      <Button
                        variant="default"
                        disabled={pending}
                        onClick={() =>
                          act(() => makeDefaultScheduleAction(s.id, s.version), t('madeDefault'))
                        }
                      >
                        {t('list.makeDefault')}
                      </Button>
                    ) : null}
                    {!s.isDefault ? (
                      <Button
                        variant="default"
                        disabled={pending}
                        onClick={() => act(() => deleteScheduleAction(s.id), t('deleted'))}
                      >
                        {t('list.delete')}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {canManage ? (
        <Card title={t('form.title')} sub={t('form.sub')}>
          <form onSubmit={submitSchedule} className="wl-form" data-testid="schedule-form">
            <Field label={t('form.name')}>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={120}
                required
              />
            </Field>
            <Field label={t('form.zone')} hint={t('form.zoneHint')}>
              <Input
                value={zone}
                onChange={(e) => setZone(e.target.value)}
                maxLength={64}
                required
              />
            </Field>
            <fieldset>
              <legend>{t('form.days')}</legend>
              <div className="row wrap">
                {WEEKDAYS.map((d) => (
                  <label key={d} className="wl-check">
                    <input
                      type="checkbox"
                      checked={days.includes(d)}
                      onChange={(e) =>
                        setDays(e.target.checked ? [...days, d] : days.filter((x) => x !== d))
                      }
                    />
                    {t(`weekday.${d}`)}
                  </label>
                ))}
              </div>
            </fieldset>
            <Field label={t('form.start')}>
              <Input
                type="time"
                value={start}
                onChange={(e) => setStart(e.target.value)}
                required
              />
            </Field>
            <Field label={t('form.end')} hint={t('form.endHint')}>
              <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} required />
            </Field>
            <Field label={t('form.break')}>
              <Input
                type="number"
                min={0}
                max={600}
                value={brk}
                onChange={(e) => setBrk(e.target.value)}
              />
            </Field>
            <Button type="submit" disabled={pending} data-testid="schedule-create">
              {t('form.create')}
            </Button>
          </form>
        </Card>
      ) : null}

      <Card title={t('holidays.title')} sub={t('holidays.sub')}>
        {holidays.length === 0 ? (
          <p className="muted" data-testid="holidays-empty">
            {t('holidays.empty')}
          </p>
        ) : (
          <ul className="wl-list" data-testid="holiday-list">
            {holidays.map((h) => (
              <li key={h.id}>
                <strong>{h.name}</strong> - {f.dateLong(h.date)}
                {h.scheduleId ? (
                  <span className="muted">
                    {' '}
                    ({t('holidays.only', { schedule: byId.get(h.scheduleId)?.name ?? '' })})
                  </span>
                ) : (
                  <span className="muted"> ({t('holidays.everyone')})</span>
                )}
                {canManage ? (
                  <Button
                    variant="default"
                    disabled={pending}
                    onClick={() => act(() => deleteHolidayAction(h.id), t('holidays.deleted'))}
                  >
                    {t('holidays.delete')}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canManage ? (
          <form
            className="wl-form"
            data-testid="holiday-form"
            onSubmit={(e) => {
              e.preventDefault();
              act(
                () =>
                  createHolidayAction({
                    date: hDate,
                    name: hName.trim(),
                    scheduleId: hSchedule || null,
                  }),
                t('holidays.created'),
                () => setHName(''),
              );
            }}
          >
            <Field label={t('holidays.date')}>
              <Input
                type="date"
                value={hDate}
                onChange={(e) => setHDate(e.target.value)}
                required
              />
            </Field>
            <Field label={t('holidays.name')}>
              <Input
                value={hName}
                onChange={(e) => setHName(e.target.value)}
                maxLength={120}
                required
              />
            </Field>
            <Field label={t('holidays.appliesTo')}>
              <NativeSelect
                value={hSchedule}
                onChange={setHSchedule}
                options={[
                  { value: '', label: t('holidays.everyone') },
                  ...schedules.map((s) => ({ value: s.id, label: s.name })),
                ]}
              />
            </Field>
            <Button type="submit" disabled={pending} data-testid="holiday-create">
              {t('holidays.create')}
            </Button>
          </form>
        ) : null}
      </Card>
    </div>
  );
}
