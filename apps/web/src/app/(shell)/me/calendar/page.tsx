import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Card } from '@plan/ui';
import { TaskRows } from '../../../../components/my-work/task-rows';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import type { MyTask } from '../../../../lib/api/my-work';
import { getMyWorkApi } from '../../../../lib/api/my-work.server';
import { hasPermission } from '../../../../lib/permissions';
import { getFormat } from '../../../../lib/server-format';
import { getSession } from '../../../../lib/session';
import { intlLocaleOf, type Locale } from '../../../../i18n/config';
import { TransitionLink } from '../../../../lib/view-transitions';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('myWork.calendar');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const MAX_CHIPS = 3;
const pad = (n: number) => String(n).padStart(2, '0');
const key = (y: number, m: number) => `${y}-${pad(m + 1)}`;

/** Month grid of the caller's tasks by due date (UTC calendar days, like the due dates themselves). */
export default async function MyCalendarPage({ searchParams }: { searchParams: Search }) {
  const [t, ts, locale, f, session, sp] = await Promise.all([
    getTranslations('myWork.calendar'),
    getTranslations('myWork.tasks'),
    getLocale(),
    getFormat(),
    getSession(),
    searchParams,
  ]);
  const tt = await getTranslations('tasks');
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'task.read'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );

  const now = new Date();
  const rawMonth = Array.isArray(sp.month) ? sp.month[0] : sp.month;
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(rawMonth ?? '');
  const year = match ? Number(match[1]) : now.getUTCFullYear();
  const month = match ? Number(match[2]) - 1 : now.getUTCMonth();
  const first = new Date(Date.UTC(year, month, 1));
  const last = new Date(Date.UTC(year, month + 1, 0));
  const lead = first.getUTCDay(); // Sunday-first grid
  const gridStart = new Date(Date.UTC(year, month, 1 - lead));
  const cells = Math.ceil((lead + last.getUTCDate()) / 7) * 7;
  const gridEnd = new Date(gridStart.getTime() + (cells - 1) * 86_400_000);
  const iso = (d: Date) => d.toISOString().slice(0, 10);

  const result = await load(async () =>
    (await getMyWorkApi()).myTasks({
      view: 'all',
      from: iso(gridStart),
      to: iso(gridEnd),
      limit: 200,
    }),
  );
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );

  const byDay = new Map<string, MyTask[]>();
  for (const task of result.data.items)
    if (task.dueDate) byDay.set(task.dueDate, [...(byDay.get(task.dueDate) ?? []), task]);
  const inMonth = result.data.items.filter((x) => x.dueDate?.startsWith(key(year, month)));

  const intl = intlLocaleOf(locale as Locale);
  const monthLabel = new Intl.DateTimeFormat(intl, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(first);
  const dow = Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(intl, { weekday: 'short', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2026, 0, 4 + i)),
    ),
  );
  const prev = key(...(month === 0 ? ([year - 1, 11] as const) : ([year, month - 1] as const)));
  const next = key(...(month === 11 ? ([year + 1, 0] as const) : ([year, month + 1] as const)));
  const today = iso(now);

  return (
    <>
      {head}
      <div className="mw-nav">
        <TransitionLink className="chip" href={`/me/calendar?month=${prev}`} data-testid="cal-prev">
          {t('prev')}
        </TransitionLink>
        <h2 aria-live="polite">{monthLabel}</h2>
        <TransitionLink className="chip" href={`/me/calendar?month=${next}`} data-testid="cal-next">
          {t('next')}
        </TransitionLink>
        <TransitionLink className="chip" href="/me/calendar" data-testid="cal-today">
          {t('today')}
        </TransitionLink>
      </div>
      {inMonth.length === 0 ? (
        <p className="muted" role="status" data-testid="cal-empty">
          {t('empty', { month: monthLabel })}
        </p>
      ) : null}
      <div
        className="mw-cal"
        role="group"
        aria-label={t('gridLabel', { month: monthLabel })}
        data-testid="cal-grid"
      >
        {dow.map((d) => (
          <div key={d} className="mw-dow">
            {d}
          </div>
        ))}
        {Array.from({ length: cells }, (_, i) => {
          const d = new Date(gridStart.getTime() + i * 86_400_000);
          const id = iso(d);
          const list = byDay.get(id) ?? [];
          const cls = [
            'mw-day',
            d.getUTCMonth() !== month ? 'out' : '',
            id === today ? 'today' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <div key={id} className={cls} data-date={id}>
              <span className="mw-dn">{f.num(d.getUTCDate())}</span>
              {list.slice(0, MAX_CHIPS).map((task) => (
                <Link
                  key={task.id}
                  href={`/tasks/${task.id}`}
                  className={task.overdue ? 'mw-chip late' : 'mw-chip'}
                  data-testid="cal-task"
                  aria-label={t('taskDue', {
                    code: task.code,
                    title: task.title,
                    date: f.dateLong(id),
                  })}
                >
                  {task.title}
                </Link>
              ))}
              {list.length > MAX_CHIPS ? (
                <span className="mw-more muted">
                  {t('more', { count: f.num(list.length - MAX_CHIPS) })}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
      {inMonth.length > 0 ? (
        <div className="mw-agenda">
          <Card>
            <TaskRows
              items={inMonth}
              locale={locale}
              label={t('gridLabel', { month: monthLabel })}
              text={{
                status: (s) => tt(`status.${s}`),
                priority: (p) => tt(`priority.${p}`),
                overdue: ts('overdue'),
                noDue: ts('noDue'),
                date: (d) => f.dateLong(d),
              }}
            />
          </Card>
        </div>
      ) : null}
    </>
  );
}
