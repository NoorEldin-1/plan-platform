import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState, Icon } from '@plan/ui';
import { projectTitle } from '../../../../components/my-work/labels';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getMyWorkApi } from '../../../../lib/api/my-work.server';
import { hasPermission } from '../../../../lib/permissions';
import { getFormat } from '../../../../lib/server-format';
import { getSession } from '../../../../lib/session';
import { TransitionLink } from '../../../../lib/view-transitions';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('myWork.projects');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const STATUS_TONE: Record<string, 'green' | 'amber' | 'blue' | 'gray'> = {
  active: 'green',
  on_hold: 'amber',
  delivered: 'blue',
  draft: 'gray',
  archived: 'gray',
};

/** "My projects": the projects the caller owns or belongs to, with their own open task count. */
export default async function MyProjectsPage({ searchParams }: { searchParams: Search }) {
  const [t, tp, locale, f, session, sp] = await Promise.all([
    getTranslations('myWork.projects'),
    getTranslations('projects'),
    getLocale(),
    getFormat(),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'project.read'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const raw = Array.isArray(sp.view) ? sp.view[0] : sp.view;
  const view = raw === 'all' ? 'all' : 'active';
  const result = await load(async () => (await getMyWorkApi()).myProjects({ view, limit: 100 }));
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  const { items, truncated } = result.data;
  return (
    <>
      {head}
      <div className="mw-bar">
        <nav className="row" aria-label={t('viewLabel')} style={{ gap: 6 }}>
          {(['active', 'all'] as const).map((v) => (
            <TransitionLink
              key={v}
              className="chip"
              href={v === 'active' ? '/me/projects' : '/me/projects?view=all'}
              aria-current={view === v ? 'page' : undefined}
              data-testid={`view-${v}`}
            >
              {t(v === 'active' ? 'viewActive' : 'viewAll')}
            </TransitionLink>
          ))}
        </nav>
        <span className="mw-count muted" role="status">
          {t('count', { count: items.length })}
        </span>
      </div>
      {items.length === 0 ? (
        <Card>
          <EmptyState icon="folder" title={t('emptyTitle')} description={t('emptyText')} />
        </Card>
      ) : (
        <Card>
          <ul className="mw-list" aria-label={t('listLabel')} data-testid="my-project-list">
            {items.map((p) => (
              <li key={p.id} className="mw-row" data-testid="my-project">
                <div className="mw-main">
                  <Link href={`/projects/${p.id}`} dir="auto">
                    <span className="muted">{p.code}</span> {projectTitle(p, locale)}
                  </Link>
                  <span className="mw-sub muted">
                    {p.relation === 'owner'
                      ? t('relationOwner')
                      : t('relationMember', { role: p.memberRole ?? '' })}
                  </span>
                </div>
                <Badge tone={STATUS_TONE[p.status] ?? 'gray'} dot>
                  {tp(`status.${p.status}` as 'status.active')}
                </Badge>
                <span className="mw-due muted">
                  <Icon name="checkSquare" size={13} /> {t('openTasks', { count: p.myOpenTasks })}
                </span>
                <span className="mw-due muted">
                  <Icon name="calendar" size={13} /> {f.date(p.targetDate)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {truncated ? <p className="hint">{t('truncated', { count: f.num(items.length) })}</p> : null}
    </>
  );
}
