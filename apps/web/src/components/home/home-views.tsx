import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState, Icon } from '@plan/ui';
import type { ExecutiveDashboard } from '../../lib/api/executive';
import type { InboxItem } from '../../lib/api/approvals';
import type { Blocker } from '../../lib/api/blockers';
import type { DailyReport } from '../../lib/api/daily-reports';
import type { MyTask } from '../../lib/api/my-work';
import type { Project } from '../../lib/api/projects';
import type { TimeEntry } from '../../lib/api/time';
import { getFormat } from '../../lib/server-format';
import { BlockersCard } from '../blockers/blockers-card';
import { blockerTasksOf } from '../blockers/tasks';
import '../blockers/blockers.css';
import { FlagBlockerButton } from '../blockers/flag-blocker-button';
import { DailyReportCard } from '../daily-report/report-card';
import { HomeActions } from '../daily-report/home-actions';
import '../daily-report/daily-report.css';
import { TaskRows } from '../my-work/task-rows';
import { isoToday } from './today';
import { TimerValue } from './timer-card';

const SHOWN = 6;
const REVIEW_STATUSES = new Set(['submitted', 'in_review', 'pending_approval']);
const WEEK_DAYS = 7;

export interface HomeData {
  tasks: MyTask[];
  approvals: InboxItem[];
  timer: TimeEntry | null;
  failed: boolean;
  canTasks: boolean;
  canApprove: boolean;
  canTimer: boolean;
  name: string;
  /** The organization's IANA time zone: "today" is its calendar day. */
  timeZone?: string;
  /** The person's daily report for today; null when they may not write one (no `daily_report.submit`). */
  dailyReport?: { date: string; report: DailyReport | null } | null;
  /** How many of the people a manager may read reports of have submitted today; null without `daily_report.read`. */
  teamReports?: { submitted: number; total: number } | null;
  /** Blocked tasks assigned to the person, with the reason they gave. */
  myBlockers?: Blocker[];
  /** Open blockers of the projects the person may assign work in; null without `task.assign`. */
  teamBlockers?: Blocker[] | null;
}

async function getTaskText() {
  const [ts, tt, f] = await Promise.all([
    getTranslations('myWork.tasks'),
    getTranslations('tasks'),
    getFormat(),
  ]);
  return {
    status: (s: string) => tt(`status.${s}` as 'status.todo'),
    priority: (p: string) => tt(`priority.${p}` as 'priority.high'),
    overdue: ts('overdue'),
    noDue: ts('noDue'),
    date: (d: string) => f.date(d),
  };
}

function Kpi({
  id,
  label,
  value,
  icon,
  href,
  delta,
  tone,
}: {
  id: string;
  label: string;
  value: string;
  icon: 'calendar' | 'alert' | 'ban' | 'approve';
  href: string;
  delta?: string;
  tone?: 'red' | 'amber' | 'muted';
}) {
  return (
    <Link href={href} className="card kpi" data-testid={`kpi-${id}`}>
      <div className="label">
        <Icon name={icon} size={15} />
        {label}
      </div>
      <div className="value">{value}</div>
      {delta ? (
        <div className="delta" style={{ color: `var(--${tone ?? 'muted'})` }}>
          {delta}
        </div>
      ) : null}
    </Link>
  );
}

/** Employee / lead / publisher home (reference `empHome`). */
export async function EmployeeHome({ data }: { data: HomeData }) {
  const [t, locale, f, text] = await Promise.all([
    getTranslations('home'),
    getLocale(),
    getFormat(),
    getTaskText(),
  ]);
  const today = isoToday(data.timeZone);
  const { tasks } = data;
  const overdue = tasks.filter((x) => x.overdue);
  const dueToday = tasks.filter((x) => !x.overdue && x.dueDate === today);
  const blocked = tasks.filter((x) => x.status === 'blocked');
  const review = tasks.filter((x) => REVIEW_STATUSES.has(x.status));
  const attention = [...overdue, ...dueToday];
  const horizon = Date.parse(`${today}T00:00:00Z`) + WEEK_DAYS * 86_400_000;
  const upcoming = tasks.filter(
    (x) =>
      !x.overdue &&
      x.dueDate &&
      x.dueDate !== today &&
      Date.parse(`${x.dueDate}T00:00:00Z`) <= horizon,
  );
  const timerTask = data.timer?.taskId ? tasks.find((x) => x.id === data.timer?.taskId) : undefined;
  const rows = (items: MyTask[], label: string) => (
    <TaskRows items={items.slice(0, SHOWN)} locale={locale} label={label} compact text={text} />
  );
  const dayItems = tasks.filter((x) => x.dueDate === today);
  const blockerNotes = Object.fromEntries(
    (data.myBlockers ?? []).flatMap((b) => (b.reason ? [[b.taskId, b.reason]] : [])),
  );

  return (
    <div className="hm-pg hm-emp" data-testid="home-employee">
      <div className="hm-head">
        <div>
          <h1>{t('emp.greeting', { name: data.name })}</h1>
          <p className="muted">
            {t('emp.sub', {
              date: f.date(today, { weekday: 'long', month: 'long', day: 'numeric' }),
            })}
          </p>
        </div>
        <HomeActions
          date={data.dailyReport?.date ?? today}
          report={data.dailyReport?.report ?? null}
          canReport={!!data.dailyReport}
          blockerTasks={data.canTasks ? blockerTasksOf(tasks) : null}
        />
      </div>

      {data.failed ? (
        <p className="hint" role="status" data-testid="home-load-failed">
          {t('loadFailed')}
        </p>
      ) : null}

      <div className="grid g4 hm-kpi4" role="group" aria-label={t('kpi.label')}>
        <Kpi
          id="dueToday"
          label={t('emp.kpi.dueToday')}
          value={f.num(dueToday.length)}
          icon="calendar"
          href="/me/tasks"
          delta={dueToday.length ? t('emp.kpi.keepGoing') : t('emp.kpi.clear')}
        />
        <Kpi
          id="overdue"
          label={t('emp.kpi.overdue')}
          value={f.num(overdue.length)}
          icon="alert"
          href="/me/tasks"
          delta={overdue.length ? t('emp.kpi.needsAttention') : undefined}
          tone="red"
        />
        <Kpi
          id="blocked"
          label={t('emp.kpi.blocked')}
          value={f.num(blocked.length)}
          icon="ban"
          href="/me/tasks"
          delta={blocked.length ? t('emp.kpi.waitingOnOthers') : undefined}
          tone="amber"
        />
        <Kpi
          id="review"
          label={t('emp.kpi.review')}
          value={f.num(review.length)}
          icon="approve"
          href={data.canApprove ? '/me/approvals' : '/me/tasks'}
        />
      </div>

      <div className="grid g-main mt" style={{ alignItems: 'start' }}>
        <div className="col" style={{ gap: 16 }}>
          <Card title={t('emp.attention.title')} sub={t('emp.attention.sub')}>
            {attention.length ? (
              rows(attention, t('emp.attention.title'))
            ) : (
              <EmptyState
                icon="check"
                title={t('emp.attention.emptyTitle')}
                description={t('emp.attention.emptyText')}
              />
            )}
            {attention.length > SHOWN ? (
              <p className="hint" style={{ margin: '8px 14px' }}>
                {t('more', { count: f.num(attention.length - SHOWN) })}
              </p>
            ) : null}
          </Card>
          {blocked.length ? (
            <Card title={t('emp.blocked.title')} sub={t('emp.blocked.sub')}>
              <TaskRows
                items={blocked.slice(0, SHOWN)}
                locale={locale}
                label={t('emp.blocked.title')}
                compact
                text={text}
                notes={blockerNotes}
              />
            </Card>
          ) : null}
          <Card title={t('emp.review.title')} sub={t('emp.review.sub')}>
            {review.length ? (
              rows(review, t('emp.review.title'))
            ) : (
              <EmptyState icon="inbox" title={t('emp.review.emptyTitle')} />
            )}
          </Card>
          {upcoming.length ? (
            <Card
              title={t('emp.next.title')}
              sub={t('emp.next.sub')}
              actions={
                <Link className="btn btn-sm" href="/me/tasks">
                  {t('tasks.all')}
                </Link>
              }
            >
              {rows(upcoming, t('emp.next.title'))}
            </Card>
          ) : null}
        </div>
        <div className="col" style={{ gap: 16 }}>
          {data.canTimer ? (
            <section className="card hm-timer" data-testid="home-timer">
              <div className="card-head">
                <div>
                  <h2 className="h3">{t('emp.timer.title')}</h2>
                  <div className="sub">{t('emp.timer.sub')}</div>
                </div>
                {data.timer ? (
                  <Badge tone="green" dot>
                    {t('emp.timer.running')}
                  </Badge>
                ) : (
                  <Badge tone="gray" dot>
                    {t('emp.timer.stopped')}
                  </Badge>
                )}
              </div>
              <TimerValue startedAt={data.timer?.startedAt ?? null} />
              <div className="hm-tname">
                {timerTask ? (
                  <>
                    <span className="mono muted">{timerTask.code}</span> {timerTask.title}
                  </>
                ) : (
                  t('emp.timer.noTask')
                )}
              </div>
              <div className="row wrap" style={{ marginTop: 14 }}>
                <Link className="btn btn-dark" href="/me/time">
                  <Icon name={data.timer ? 'stop' : 'play'} size={16} />
                  {t('emp.timer.open')}
                </Link>
              </div>
            </section>
          ) : null}
          <Card
            title={t('emp.day.title')}
            sub={f.date(today, { weekday: 'long', month: 'short', day: 'numeric' })}
            actions={
              <Link className="btn btn-sm" href="/me/calendar">
                {t('emp.day.calendar')}
              </Link>
            }
          >
            {dayItems.length ? (
              <ul className="hm-day" data-testid="home-day">
                {dayItems.map((x) => (
                  <li key={x.id}>
                    <span className="hm-time mono">{t('emp.day.allDay')}</span>
                    <span className="hm-dot blue">
                      <Icon name="checkSquare" size={13} />
                    </span>
                    <div className="hm-day-t">
                      <Link href={`/tasks/${x.id}`}>{x.title}</Link>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {x.code}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                icon="calendar"
                title={t('emp.day.emptyTitle')}
                description={t('emp.day.emptyText')}
              />
            )}
          </Card>
          {data.dailyReport ? (
            <DailyReportCard
              date={data.dailyReport.date}
              report={data.dailyReport.report}
              {...(data.timeZone ? { timeZone: data.timeZone } : {})}
              extra={
                data.canTasks ? (
                  <FlagBlockerButton tasks={blockerTasksOf(tasks)} testId="card-blocker" />
                ) : null
              }
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ApprovalQueue({
  approvals,
  t,
  f,
  ts,
}: {
  approvals: InboxItem[];
  t: Awaited<ReturnType<typeof getTranslations>>;
  f: Awaited<ReturnType<typeof getFormat>>;
  ts: Awaited<ReturnType<typeof getTranslations>>;
}) {
  return approvals.length === 0 ? (
    <EmptyState
      icon="inbox"
      title={t('approvals.emptyTitle')}
      description={t('approvals.emptyText')}
    />
  ) : (
    <ul className="mw-list" data-testid="home-approvals">
      {approvals.slice(0, 5).map((a) => (
        <li key={`${a.request.id}:${a.step.id}:${a.approverMembershipId}`} className="mw-row">
          <div className="mw-main">
            <Link href={`/approvals/requests/${a.request.id}`}>{a.step.name}</Link>
            <span className="mw-sub muted">{a.request.resourceType}</span>
          </div>
          {a.step.overdue ? <Badge tone="red">{ts('overdue')}</Badge> : null}
          <span className="mw-due muted">
            {a.step.dueAt
              ? t('approvals.due', { when: f.date(a.step.dueAt) })
              : t('approvals.noDue')}
          </span>
        </li>
      ))}
    </ul>
  );
}

const PROJECT_TONE: Record<string, 'green' | 'amber' | 'blue' | 'gray'> = {
  active: 'green',
  on_hold: 'amber',
  delivered: 'blue',
  draft: 'gray',
  archived: 'gray',
};

/** Owner / project-manager home (reference `mgrHome`): workspace counts, projects, the approval queue. */
export async function ManagerHome({
  data,
  projects,
  exec,
  canCreateProject,
}: {
  data: HomeData;
  projects: Project[];
  exec: ExecutiveDashboard | null;
  canCreateProject: boolean;
}) {
  const [t, ts, tp, locale, f] = await Promise.all([
    getTranslations('home'),
    getTranslations('myWork.tasks'),
    getTranslations('projects'),
    getLocale(),
    getFormat(),
  ]);
  const ar = locale === 'ar';
  const overdue = exec
    ? exec.metrics.overdueTasks.count
    : data.tasks.filter((x) => x.overdue).length;
  const kpis = [
    {
      id: 'projects',
      icon: 'folder' as const,
      label: t('mgr.kpi.projects'),
      value: projects.length,
    },
    ...(data.canTasks
      ? [
          {
            id: 'open',
            icon: 'checkSquare' as const,
            label: t('mgr.kpi.open'),
            value: data.tasks.length,
          },
        ]
      : []),
    {
      id: 'overdue',
      icon: 'alert' as const,
      label: t('mgr.kpi.overdue'),
      value: overdue,
      bad: overdue > 0,
    },
    ...(data.canApprove
      ? [
          {
            id: 'approvals',
            icon: 'approve' as const,
            label: t('mgr.kpi.approvals'),
            value: data.approvals.length,
          },
        ]
      : []),
  ];
  return (
    <div className="hm-pg hm-mgr" data-testid="home-manager">
      <div className="hm-head">
        <div>
          <h1>{t('greeting', { name: data.name })}</h1>
          <p className="muted">{t('sub')}</p>
        </div>
        {canCreateProject ? (
          <div className="row wrap">
            <Link className="btn btn-dark" href="/projects/new">
              <Icon name="plus" size={16} />
              {t('mgr.projects.create')}
            </Link>
          </div>
        ) : null}
      </div>

      {data.failed ? (
        <p className="hint" role="status" data-testid="home-load-failed">
          {t('loadFailed')}
        </p>
      ) : null}

      <div className="hm-kpis" role="list" aria-label={t('kpi.label')}>
        {kpis.map((k) => (
          <div className="hm-kpi" key={k.id} role="listitem" data-testid={`kpi-${k.id}`}>
            <div className="hm-kl">
              <Icon name={k.icon} size={15} />
              {k.label}
            </div>
            <div className={`hm-kv${'bad' in k && k.bad ? ' hm-red' : ''}`}>{f.num(k.value)}</div>
          </div>
        ))}
      </div>

      <div className="hm-layout">
        <div className="col" style={{ gap: 16, minWidth: 0 }}>
          <Card
            title={t('mgr.projects.title')}
            sub={t('mgr.projects.sub')}
            actions={
              <Link className="btn btn-sm btn-ghost" href="/projects">
                {t('mgr.projects.all')}
              </Link>
            }
          >
            {projects.length === 0 ? (
              <EmptyState
                icon="folder"
                title={t('mgr.projects.emptyTitle')}
                description={t('mgr.projects.emptyText')}
              />
            ) : (
              <div className="table-wrap">
                <table className="table hm-table" data-testid="home-projects">
                  <thead>
                    <tr>
                      <th>{t('mgr.projects.cols.project')}</th>
                      <th>{t('mgr.projects.cols.status')}</th>
                      <th>{t('mgr.projects.cols.deadline')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projects.slice(0, 8).map((p) => (
                      <tr key={p.id}>
                        <td>
                          <Link href={`/projects/${p.id}`} className="hm-pn">
                            <b>{ar && p.titleAr ? p.titleAr : p.title}</b>
                            <span className="muted">
                              {p.code} · {p.owner.displayName}
                            </span>
                          </Link>
                        </td>
                        <td>
                          <Badge tone={PROJECT_TONE[p.status] ?? 'gray'} dot>
                            {tp(`status.${p.status}` as 'status.active')}
                          </Badge>
                        </td>
                        <td className="hm-dl">
                          <Icon name="calendar" size={14} /> {f.date(p.targetDate)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
        <div className="col" style={{ gap: 16, minWidth: 0 }}>
          {data.teamReports ? (
            <Card
              title={t('mgr.reports.title')}
              sub={t('mgr.reports.sub')}
              actions={
                <Link className="btn btn-sm btn-ghost" href="/me/team-reports">
                  {t('mgr.reports.open')}
                </Link>
              }
              data-testid="home-team-reports"
            >
              <p className="dr-text" style={{ fontWeight: 600 }}>
                {t('mgr.reports.count', {
                  submitted: f.num(data.teamReports.submitted),
                  total: f.num(data.teamReports.total),
                })}
              </p>
            </Card>
          ) : null}
          {data.teamBlockers ? <BlockersCard items={data.teamBlockers} /> : null}
          {data.canApprove ? (
            <Card
              title={t('approvals.title')}
              sub={t('approvals.sub')}
              actions={
                <Link className="btn btn-sm" href="/me/approvals">
                  {t('approvals.all')}
                </Link>
              }
            >
              <ApprovalQueue approvals={data.approvals} t={t} f={f} ts={ts} />
            </Card>
          ) : null}
          {exec ? (
            <Card
              title={t('mgr.attention.title')}
              sub={t('mgr.attention.sub')}
              actions={
                <Link className="btn btn-sm btn-ghost" href="/executive">
                  {t('mgr.attention.open')}
                </Link>
              }
              data-testid="home-exceptions"
            >
              {exec.exceptions.length === 0 ? (
                <EmptyState icon="check" title={t('emp.attention.emptyTitle')} />
              ) : (
                <ul className="hm-ex">
                  {exec.exceptions.slice(0, 6).map((e, i) => (
                    <li key={`${e.kind}-${e.href}-${i}`}>
                      <Link href={e.href} className="hm-exrow">
                        <span className="hm-ex-main">
                          <b>{ar && e.titleAr ? e.titleAr : e.title}</b>
                        </span>
                        <Icon name="chevRight" size={16} className="flip muted" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
