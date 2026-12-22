import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState } from '@plan/ui';
import type { MemberWorkload, Totals, Week, Workload } from '../../lib/api/capacity';
import { getFormat } from '../../lib/server-format';
import { PlanTask, type Person } from './plan-task';
import { WorkloadFilters } from './workload-filters';
import {
  WEEK_CHOICES,
  addDays,
  bpToPercent,
  byLoad,
  dataGaps,
  weekStart,
  weeksOf,
  workloadHref,
  type WorkloadFilters as Filters,
} from './workload-logic';

type T = Awaited<ReturnType<typeof getTranslations>>;
type F = Awaited<ReturnType<typeof getFormat>>;
interface Ctx {
  data: Workload;
  t: T;
  ts: T;
  f: F;
  people: Person[];
  canPlan: boolean;
}

const percent = (bp: number, t: T, f: F, digits = 2): string =>
  t('percent', {
    value: f.num(Number(bpToPercent(bp)), {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }),
  });

function Utilization({ totals, t, f }: { totals: Totals; t: T; f: F }) {
  if (totals.utilizationBp === null) {
    return (
      <Badge tone="amber" data-testid="unavailable">
        {t('state.unavailable')}
      </Badge>
    );
  }
  return (
    <span className="wl-util">
      <b data-testid="utilization">{percent(totals.utilizationBp, t, f)}</b>
      {totals.state === 'over' ? <Badge tone="red">{t('state.over')}</Badge> : null}
    </span>
  );
}

function Flags({ m, t, f }: { m: MemberWorkload; t: T; f: F }) {
  const { totals } = m;
  const reason = totals.unavailableReason;
  return (
    <ul className="wl-flags">
      {totals.state === 'unavailable' && reason ? <li>{t(`reason.${reason}`)}</li> : null}
      {totals.scheduledWorkOnUnavailable ? (
        <li className="wl-bad" data-testid="flag-scheduled">
          {t('flags.scheduledWhileUnavailable')}
        </li>
      ) : null}
      {totals.conflictWeeks > 0 && !totals.scheduledWorkOnUnavailable ? (
        <li className="wl-bad" data-testid="flag-conflict">
          {t('flags.conflict', { count: totals.conflictWeeks })}
        </li>
      ) : null}
      {m.overdueTasks > 0 ? (
        <li className="wl-bad">{t('flags.overdue', { count: m.overdueTasks })}</li>
      ) : null}
      {totals.unavailableEffortMinutes > 0 && !totals.scheduledWorkOnUnavailable ? (
        <li>{t('flags.unavailableEffort', { time: f.mins(totals.unavailableEffortMinutes) })}</li>
      ) : null}
    </ul>
  );
}

/** One week of one person: the bar is planned / available, and the text says the same without the color. */
function WeekCell({ w, t, f }: { w: Week; t: T; f: F }) {
  const pct = w.utilizationBp === null ? null : w.utilizationBp / 100;
  const state =
    w.assignedMinutes > w.availableMinutes ? 'over' : w.availableMinutes === 0 ? 'off' : 'ok';
  return (
    <td className="wl-cell" data-state={state}>
      <span className="wl-cell-top">
        <b>
          {w.utilizationBp === null ? t('state.unavailable') : percent(w.utilizationBp, t, f, 0)}
        </b>
      </span>
      <span className="wl-bar" aria-hidden="true">
        <i style={{ inlineSize: `${pct === null ? 0 : Math.min(100, pct)}%` }} />
      </span>
      <span className="muted">
        {t('cell', { planned: f.mins(w.assignedMinutes), available: f.mins(w.availableMinutes) })}
      </span>
      {w.holidays.map((h) => (
        <span key={`${h.day}-${h.name}`} className="muted">
          {h.name}
        </span>
      ))}
    </td>
  );
}

function Tasks({ m, ctx }: { m: MemberWorkload; ctx: Ctx }) {
  const { data, t, ts, f, people, canPlan } = ctx;
  const hidden = m.openTasks - m.items.length;
  return (
    <details className="wl-detail">
      <summary>{t('detail.summary', { count: m.openTasks })}</summary>
      {m.items.length > 0 ? (
        <ul className="wl-tasks" aria-label={t('detail.caption', { name: m.displayName })}>
          {m.items.map((x) => {
            const task = data.tasks[x.taskId];
            if (!task) return null;
            const project = data.projects[task.projectId];
            return (
              <li key={x.taskId}>
                <div className="wl-task-name">
                  <Link href={`/tasks/${encodeURIComponent(x.taskId)}`}>{task.title}</Link>
                  <span className="muted">
                    {task.code}
                    {project ? ` · ${project.title}` : ''} · {ts(task.status)}
                  </span>
                </div>
                <span>
                  {x.minutes === null ? (
                    <Badge tone="amber">{t('detail.noEstimate')}</Badge>
                  ) : (
                    f.mins(x.minutes)
                  )}
                </span>
                <span>
                  {x.overdue && task.dueDate ? (
                    <Badge tone="red">{t('detail.overdue', { date: f.date(task.dueDate) })}</Badge>
                  ) : task.dueDate ? (
                    t('detail.due', { date: f.date(task.dueDate) })
                  ) : x.scheduled && task.startDate ? (
                    t('detail.starts', { date: f.date(task.startDate) })
                  ) : (
                    <Badge tone="amber">{t('detail.noDates')}</Badge>
                  )}
                </span>
                {canPlan ? (
                  <PlanTask
                    // Remount after a save: the form starts from the stored values and version.
                    key={task.version}
                    taskId={x.taskId}
                    task={task}
                    membershipId={m.membershipId}
                    people={people}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {hidden > 0 ? <p className="muted">{t('detail.hidden', { count: hidden })}</p> : null}
      {m.openTasks === 0 ? <p className="muted">{t('detail.none')}</p> : null}
    </details>
  );
}

/**
 * Workload (task 3.10): per person and week, planned effort against available time, with the tasks behind it and a
 * way to fix them in place. Zero capacity is shown as "Unavailable" (never a percentage), and effort planned against
 * it is flagged.
 */
export async function WorkloadView({
  data,
  filters,
  departments,
  projects,
  canPlan,
}: {
  data: Workload;
  filters: Filters;
  departments: { id: string; label: string }[];
  projects: { id: string; label: string }[];
  canPlan: boolean;
}) {
  const [t, ts, f] = await Promise.all([
    getTranslations('workload'),
    getTranslations('tasks.status'),
    getFormat(),
  ]);
  const { from, to } = data.period;
  const span = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const weeks = weeksOf(from, to);
  const shift = (days: number) => workloadHref(addDays(from, days), addDays(to, days), filters);
  const length = (n: number) => {
    const start = weekStart(from);
    return workloadHref(start, addDays(start, n * 7 - 1), filters);
  };
  const members = [...data.members].sort(byLoad);
  const people: Person[] = [...data.members]
    .sort((a, b) => (a.totals.utilizationBp ?? Infinity) - (b.totals.utilizationBp ?? Infinity))
    .map((m) => ({
      id: m.membershipId,
      label: `${m.displayName} · ${
        m.totals.utilizationBp === null
          ? t('state.unavailable')
          : percent(m.totals.utilizationBp, t, f, 0)
      }`,
    }));
  const ctx: Ctx = { data, t, ts, f, people, canPlan };
  const over = data.members.filter((m) => m.totals.conflictWeeks > 0).length;
  const gaps = dataGaps(data);
  const noSchedule = data.members.filter(
    (m) => m.totals.unavailableReason === 'no_schedule',
  ).length;
  const columns = data.members[0]?.weeks ?? [];

  return (
    <div className="wl-page" data-testid="workload">
      <div className="wl-tools">
        <nav className="wl-nav" aria-label={t('nav.label')}>
          <Link className="chip" href={shift(-span)}>
            {t('nav.previous')}
          </Link>
          <span data-testid="period">{`${f.dateLong(from)} - ${f.dateLong(to)}`}</span>
          <Link className="chip" href={shift(span)}>
            {t('nav.next')}
          </Link>
          <Link className="chip" href={`/workload?${new URLSearchParams({ ...filters })}`}>
            {t('nav.today')}
          </Link>
        </nav>
        <div className="wl-nav" role="group" aria-label={t('nav.length')}>
          {WEEK_CHOICES.map((n) => (
            <Link
              key={n}
              className="chip"
              href={length(n)}
              {...(weeks === n ? { 'aria-current': 'true' as const } : {})}
            >
              {t('nav.weeks', { count: n })}
            </Link>
          ))}
        </div>
        <div className="wl-nav wl-filters">
          <WorkloadFilters
            from={from}
            to={to}
            filters={filters}
            departments={departments}
            projects={projects}
          />
        </div>
      </div>

      <Card title={t('summary.title')} sub={t('summary.sub')}>
        <dl className="wl-summary" data-testid="summary">
          <div>
            <dt>{t('col.utilization')}</dt>
            <dd>
              <Utilization totals={data.totals} t={t} f={f} />
            </dd>
          </div>
          <div>
            <dt>{t('col.assigned')}</dt>
            <dd>{f.mins(data.totals.assignedMinutes)}</dd>
          </div>
          <div>
            <dt>{t('col.available')}</dt>
            <dd>{f.mins(data.totals.availableMinutes)}</dd>
          </div>
          <div>
            <dt>{t('col.actual')}</dt>
            <dd>{f.mins(data.totals.actualMinutes)}</dd>
          </div>
          <div>
            <dt>{t('summary.over')}</dt>
            <dd>{f.num(over)}</dd>
          </div>
          <div>
            <dt>{t('summary.overdue')}</dt>
            <dd>{f.num(gaps.overdue)}</dd>
          </div>
        </dl>
        {gaps.noEstimate + gaps.noDates + noSchedule > 0 ? (
          <div className="wl-gaps" role="note" data-testid="workload-gaps">
            <b>{t('gaps.title')}</b>
            <ul>
              {gaps.noEstimate > 0 ? (
                <li>{t('gaps.noEstimate', { count: gaps.noEstimate })}</li>
              ) : null}
              {gaps.noDates > 0 ? <li>{t('gaps.noDates', { count: gaps.noDates })}</li> : null}
              {noSchedule > 0 ? <li>{t('gaps.noSchedule', { count: noSchedule })}</li> : null}
            </ul>
          </div>
        ) : null}
      </Card>

      {members.length === 0 ? (
        <EmptyState icon="users" title={t('empty.title')} description={t('empty.text')} />
      ) : (
        <div className="wl-table-wrap" role="region" aria-label={t('table.label')} tabIndex={0}>
          <table className="table wl-table" data-testid="workload-table">
            <caption className="sr-only">{t('table.label')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('col.person')}</th>
                <th scope="col">{t('col.total')}</th>
                {columns.map((w) => (
                  <th key={w.from} scope="col">{`${f.date(w.from)} - ${f.date(w.to)}`}</th>
                ))}
              </tr>
            </thead>
            {members.map((m) => (
              <tbody key={m.membershipId} data-testid={`member-${m.membershipId}`}>
                <tr>
                  <th scope="row">
                    <span className="wl-name">{m.displayName}</span>
                    <Flags m={m} t={t} f={f} />
                  </th>
                  <td>
                    <Utilization totals={m.totals} t={t} f={f} />
                    <span className="wl-line muted">
                      {t('cell', {
                        planned: f.mins(m.totals.assignedMinutes),
                        available: f.mins(m.totals.availableMinutes),
                      })}
                    </span>
                    <span className="wl-line muted">
                      {t('logged', { time: f.mins(m.totals.actualMinutes) })}
                    </span>
                  </td>
                  {m.weeks.map((w) => (
                    <WeekCell key={w.from} w={w} t={t} f={f} />
                  ))}
                </tr>
                <tr className="wl-more">
                  <td colSpan={2 + columns.length}>
                    <Tasks m={m} ctx={ctx} />
                  </td>
                </tr>
              </tbody>
            ))}
          </table>
        </div>
      )}
      {data.truncated ? <p className="muted">{t('truncated')}</p> : null}
      <details className="wl-detail">
        <summary>{t('how')}</summary>
        <p className="muted">{t('formula')}</p>
        <p className="muted">{t('timeZone', { zone: data.period.timeZone })}</p>
      </details>
    </div>
  );
}
