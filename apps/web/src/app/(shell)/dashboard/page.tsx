import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState } from '@plan/ui';
import '../../../components/approvals/approvals.css';
import '../../../components/my-work/my-work.css';
import { TaskRows } from '../../../components/my-work/task-rows';
import type { InboxItem } from '../../../lib/api/approvals';
import { getApprovalsApi } from '../../../lib/api/approvals.server';
import type { MyTasksPage } from '../../../lib/api/my-work';
import { getMyWorkApi } from '../../../lib/api/my-work.server';
import { hasPermission } from '../../../lib/permissions';
import { getFormat } from '../../../lib/server-format';
import { getSession } from '../../../lib/session';
import { load } from '../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dashboard');
  return { title: t('title') };
}

const SHOWN_TASKS = 6;
const SHOWN_APPROVALS = 5;
const WEEK_MS = 7 * 86_400_000;

/**
 * Employee home (task 2.12): the signed-in person's own tasks and pending approvals. Everything comes from APIs
 * that apply the caller's permissions, and a block the person may not use is not shown at all.
 */
export default async function DashboardPage() {
  const [t, ts, tt, locale, f, session] = await Promise.all([
    getTranslations('home'),
    getTranslations('myWork.tasks'),
    getTranslations('tasks'),
    getLocale(),
    getFormat(),
    getSession(),
  ]);
  const canTasks = hasPermission(session.permissions, 'task.read');
  const canApprove = hasPermission(session.permissions, 'approval.decide');

  const [tasksResult, approvalsResult] = await Promise.all([
    canTasks
      ? load<MyTasksPage>(async () => (await getMyWorkApi()).myTasks({ view: 'open', limit: 200 }))
      : null,
    canApprove ? load(async () => (await getApprovalsApi()).inbox({ limit: 50 })) : null,
  ]);

  const tasks = tasksResult?.kind === 'ok' ? tasksResult.data.items : [];
  const now = Date.now();
  const dueWeek = tasks.filter((x) => {
    if (!x.dueDate || x.overdue) return false;
    const due = Date.parse(`${x.dueDate}T00:00:00Z`);
    return due - now <= WEEK_MS;
  }).length;
  const overdue = tasks.filter((x) => x.overdue).length;
  const approvals: InboxItem[] = approvalsResult?.kind === 'ok' ? approvalsResult.data.items : [];
  const failed = tasksResult?.kind === 'error' || approvalsResult?.kind === 'error';
  const first = session.user.name.split(' ')[0] ?? '';

  const kpis = [
    ...(canTasks
      ? [
          { id: 'open', label: t('kpi.open'), value: tasks.length, bad: false },
          { id: 'dueWeek', label: t('kpi.dueWeek'), value: dueWeek, bad: false },
          { id: 'overdue', label: t('kpi.overdue'), value: overdue, bad: overdue > 0 },
        ]
      : []),
    ...(canApprove
      ? [{ id: 'approvals', label: t('kpi.approvals'), value: approvals.length, bad: false }]
      : []),
  ];

  return (
    <div className="hm-pg mw-area">
      <div className="hm-head">
        <div>
          <h1>{t('greeting', { name: first })}</h1>
          <p className="muted">{t('sub')}</p>
        </div>
      </div>

      {failed ? (
        <p className="hint" role="status" data-testid="home-load-failed">
          {t('loadFailed')}
        </p>
      ) : null}

      {kpis.length > 0 ? (
        <div className="mw-kpis" role="list" aria-label={t('kpi.label')}>
          {kpis.map((k) => (
            <div
              key={k.id}
              className={k.bad ? 'mw-kpi bad' : 'mw-kpi'}
              role="listitem"
              data-testid={`kpi-${k.id}`}
            >
              <span className="muted">{k.label}</span>
              <b>{f.num(k.value)}</b>
            </div>
          ))}
        </div>
      ) : null}

      <div className="mw-home">
        {canTasks ? (
          <Card
            title={t('tasks.title')}
            sub={t('tasks.sub')}
            actions={
              <Link className="btn btn-sm" href="/me/tasks">
                {t('tasks.all')}
              </Link>
            }
          >
            {tasks.length === 0 ? (
              <EmptyState
                icon="checkSquare"
                title={t('tasks.emptyTitle')}
                description={t('tasks.emptyText')}
              />
            ) : (
              <>
                <TaskRows
                  items={tasks.slice(0, SHOWN_TASKS)}
                  locale={locale}
                  label={t('tasks.title')}
                  compact
                  text={{
                    status: (s) => tt(`status.${s}`),
                    priority: (p) => tt(`priority.${p}`),
                    overdue: ts('overdue'),
                    noDue: ts('noDue'),
                    date: (d) => f.date(d),
                  }}
                />
                {tasks.length > SHOWN_TASKS ? (
                  <p className="hint" style={{ margin: '8px 14px' }}>
                    {t('more', { count: f.num(tasks.length - SHOWN_TASKS) })}
                  </p>
                ) : null}
              </>
            )}
          </Card>
        ) : null}

        {canApprove ? (
          <Card
            title={t('approvals.title')}
            sub={t('approvals.sub')}
            actions={
              <Link className="btn btn-sm" href="/me/approvals">
                {t('approvals.all')}
              </Link>
            }
          >
            {approvals.length === 0 ? (
              <EmptyState
                icon="inbox"
                title={t('approvals.emptyTitle')}
                description={t('approvals.emptyText')}
              />
            ) : (
              <ul className="mw-list" data-testid="home-approvals">
                {approvals.slice(0, SHOWN_APPROVALS).map((a) => (
                  <li
                    key={`${a.request.id}:${a.step.id}:${a.approverMembershipId}`}
                    className="mw-row"
                  >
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
            )}
          </Card>
        ) : null}
      </div>
      {!canTasks && !canApprove ? (
        <Card>
          <EmptyState title={t('tasks.emptyTitle')} description={t('tasks.emptyText')} />
        </Card>
      ) : null}
    </div>
  );
}
