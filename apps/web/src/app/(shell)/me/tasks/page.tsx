import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Card, EmptyState } from '@plan/ui';
import { blockerTasksOf } from '../../../../components/blockers/tasks';
import { FlagBlockerButton } from '../../../../components/blockers/flag-blocker-button';
import { TaskRows } from '../../../../components/my-work/task-rows';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getBlockersApi } from '../../../../lib/api/blockers.server';
import { getMyWorkApi } from '../../../../lib/api/my-work.server';
import { hasPermission } from '../../../../lib/permissions';
import { getFormat } from '../../../../lib/server-format';
import { getSession } from '../../../../lib/session';
import { TransitionLink } from '../../../../lib/view-transitions';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('myWork.tasks');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function MyTasksPage({ searchParams }: { searchParams: Search }) {
  const [t, locale, f, session, sp] = await Promise.all([
    getTranslations('myWork.tasks'),
    getLocale(),
    getFormat(),
    getSession(),
    searchParams,
  ]);
  const ts = await getTranslations('tasks');
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'task.read'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const raw = Array.isArray(sp.view) ? sp.view[0] : sp.view;
  const view = raw === 'all' ? 'all' : 'open';
  const result = await load(async () => (await getMyWorkApi()).myTasks({ view, limit: 200 }));
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  const { items, truncated } = result.data;
  const mine = await load(async () => (await getBlockersApi()).list('mine', 100));
  const notes = Object.fromEntries(
    (mine.kind === 'ok' ? mine.data.items : []).flatMap((b) =>
      b.reason ? [[b.taskId, b.reason]] : [],
    ),
  );
  return (
    <>
      <PageHead
        title={t('title')}
        sub={t('sub')}
        actions={<FlagBlockerButton tasks={blockerTasksOf(items)} />}
      />
      <div className="mw-bar">
        <nav className="row" aria-label={t('viewLabel')} style={{ gap: 6 }}>
          {(['open', 'all'] as const).map((v) => (
            <TransitionLink
              key={v}
              className="chip"
              href={v === 'open' ? '/me/tasks' : '/me/tasks?view=all'}
              aria-current={view === v ? 'page' : undefined}
              data-testid={`view-${v}`}
            >
              {t(v === 'open' ? 'viewOpen' : 'viewAll')}
            </TransitionLink>
          ))}
        </nav>
        <span className="mw-count muted" role="status">
          {t('count', { count: items.length })}
        </span>
      </div>
      {items.length === 0 ? (
        <Card>
          <EmptyState
            icon="checkSquare"
            title={view === 'all' ? t('emptyAllTitle') : t('emptyTitle')}
            description={t('emptyText')}
          />
        </Card>
      ) : (
        <Card>
          <TaskRows
            items={items}
            locale={locale}
            label={t('listLabel')}
            notes={notes}
            text={{
              status: (s) => ts(`status.${s}`),
              priority: (p) => ts(`priority.${p}`),
              overdue: t('overdue'),
              noDue: t('noDue'),
              date: (d) => f.dateLong(d),
            }}
          />
        </Card>
      )}
      {truncated ? <p className="hint">{t('truncated', { count: f.num(items.length) })}</p> : null}
    </>
  );
}
