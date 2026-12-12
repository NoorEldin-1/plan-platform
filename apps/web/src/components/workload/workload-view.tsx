import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState } from '@plan/ui';
import type { MemberWorkload, Totals, Workload } from '../../lib/api/capacity';
import { getFormat } from '../../lib/server-format';
import { addDays, bpToPercent } from './workload-logic';

type T = Awaited<ReturnType<typeof getTranslations>>;
type F = Awaited<ReturnType<typeof getFormat>>;

function Utilization({ totals, t, f }: { totals: Totals; t: T; f: F }) {
  if (totals.utilizationBp === null) {
    return (
      <Badge tone="amber" data-testid="unavailable">
        {t('state.unavailable')}
      </Badge>
    );
  }
  const pct = bpToPercent(totals.utilizationBp) as string;
  return (
    <span>
      <span data-testid="utilization">
        {t('percent', {
          value: f.num(Number(pct), { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        })}
      </span>{' '}
      {totals.state === 'over' ? <Badge tone="red">{t('state.over')}</Badge> : null}
    </span>
  );
}

function Flags({ totals, t }: { totals: Totals; t: T }) {
  const reason = totals.unavailableReason;
  return (
    <ul className="wl-flags">
      {totals.state === 'unavailable' && reason ? <li>{t(`reason.${reason}`)}</li> : null}
      {totals.scheduledWorkOnUnavailable ? (
        <li data-testid="flag-scheduled">{t('flags.scheduledWhileUnavailable')}</li>
      ) : null}
      {totals.conflictWeeks > 0 && !totals.scheduledWorkOnUnavailable ? (
        <li data-testid="flag-conflict">{t('flags.conflict', { count: totals.conflictWeeks })}</li>
      ) : null}
      {totals.unestimatedTasks > 0 ? (
        <li>{t('flags.unestimated', { count: totals.unestimatedTasks })}</li>
      ) : null}
      {totals.unavailableEffortMinutes > 0 ? (
        <li>{t('flags.unavailableEffort', { count: totals.unavailableEffortMinutes })}</li>
      ) : null}
    </ul>
  );
}

function Detail({ m, data, t, f }: { m: MemberWorkload; data: Workload; t: T; f: F }) {
  const items = m.weeks.flatMap((w) =>
    w.contributors.map((c) => ({ ...c, week: w.from, key: `${w.from}-${c.taskId ?? 'hidden'}` })),
  );
  return (
    <details className="wl-detail">
      <summary>{t('detail.summary')}</summary>
      <table className="table">
        <caption className="sr-only">{t('detail.caption', { name: m.displayName })}</caption>
        <thead>
          <tr>
            <th scope="col">{t('detail.week')}</th>
            <th scope="col">{t('col.available')}</th>
            <th scope="col">{t('col.assigned')}</th>
            <th scope="col">{t('col.utilization')}</th>
          </tr>
        </thead>
        <tbody>
          {m.weeks.map((w) => (
            <tr key={w.from}>
              <td>{`${f.date(w.from)} - ${f.date(w.to)}`}</td>
              <td>{f.mins(w.availableMinutes)}</td>
              <td>{f.mins(w.assignedMinutes)}</td>
              <td>
                {w.utilizationBp === null
                  ? t('state.unavailable')
                  : t('percent', { value: f.num(Number(bpToPercent(w.utilizationBp))) })}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {items.length > 0 ? (
        <>
          <h3>{t('detail.tasks')}</h3>
          <ul>
            {items.map((c) => {
              const task = c.taskId ? data.tasks[c.taskId] : undefined;
              return (
                <li key={c.key}>
                  {task ? `${task.code} ${task.title}` : t('detail.hidden')}
                  {' - '}
                  {f.mins(c.minutes)}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {m.unscheduled.tasks > 0 ? (
        <p className="muted">
          {t('detail.unscheduled', {
            count: m.unscheduled.tasks,
            minutes: f.mins(m.unscheduled.minutes),
          })}
        </p>
      ) : null}
    </details>
  );
}

/**
 * Workload (task 3.10): per person, the period's available time, planned effort and utilization. Zero capacity is
 * shown as "Unavailable" (never a percentage), and effort planned against it is flagged.
 */
export async function WorkloadView({ data }: { data: Workload }) {
  const [t, f] = await Promise.all([getTranslations('workload'), getFormat()]);
  const { from, to } = data.period;
  const span = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const link = (shift: number) => `/workload?from=${addDays(from, shift)}&to=${addDays(to, shift)}`;
  return (
    <div className="wl-page" data-testid="workload">
      <nav className="wl-nav" aria-label={t('nav.label')}>
        <Link className="chip" href={link(-span)}>
          {t('nav.previous')}
        </Link>
        <span data-testid="period">{`${f.dateLong(from)} - ${f.dateLong(to)}`}</span>
        <Link className="chip" href={link(span)}>
          {t('nav.next')}
        </Link>
      </nav>
      <Card title={t('summary.title')} sub={t('summary.sub')}>
        <dl className="wl-summary" data-testid="summary">
          <div>
            <dt>{t('col.available')}</dt>
            <dd>{f.mins(data.totals.availableMinutes)}</dd>
          </div>
          <div>
            <dt>{t('col.assigned')}</dt>
            <dd>{f.mins(data.totals.assignedMinutes)}</dd>
          </div>
          <div>
            <dt>{t('col.utilization')}</dt>
            <dd>
              <Utilization totals={data.totals} t={t} f={f} />
            </dd>
          </div>
          <div>
            <dt>{t('col.actual')}</dt>
            <dd>{f.mins(data.totals.actualMinutes)}</dd>
          </div>
        </dl>
        <p className="muted">{t('formula')}</p>
      </Card>
      {data.members.length === 0 ? (
        <EmptyState icon="users" title={t('empty.title')} description={t('empty.text')} />
      ) : (
        <div className="wl-table-wrap" role="region" aria-label={t('table.label')} tabIndex={0}>
          <table className="table wl-table" data-testid="workload-table">
            <caption className="sr-only">{t('table.label')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('col.person')}</th>
                <th scope="col">{t('col.available')}</th>
                <th scope="col">{t('col.assigned')}</th>
                <th scope="col">{t('col.utilization')}</th>
                <th scope="col">{t('col.actual')}</th>
                <th scope="col">{t('col.notes')}</th>
              </tr>
            </thead>
            <tbody>
              {data.members.map((m) => (
                <tr key={m.membershipId} data-testid={`member-${m.membershipId}`}>
                  <th scope="row">
                    {m.displayName}
                    <Detail m={m} data={data} t={t} f={f} />
                  </th>
                  <td>{f.mins(m.totals.availableMinutes)}</td>
                  <td>{f.mins(m.totals.assignedMinutes)}</td>
                  <td>
                    <Utilization totals={m.totals} t={t} f={f} />
                  </td>
                  <td>{f.mins(m.totals.actualMinutes)}</td>
                  <td>
                    <Flags totals={m.totals} t={t} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data.truncated ? <p className="muted">{t('truncated')}</p> : null}
      <p className="muted">{t('timeZone', { zone: data.period.timeZone })}</p>
    </div>
  );
}
