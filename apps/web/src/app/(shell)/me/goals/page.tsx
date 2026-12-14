import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState, Progress } from '@plan/ui';
import '../../../../components/goals/goals.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { percent } from '../../../../lib/api/goals';
import { getMyWorkApi } from '../../../../lib/api/my-work.server';
import { hasPermission } from '../../../../lib/permissions';
import { getFormat } from '../../../../lib/server-format';
import { getSession } from '../../../../lib/session';
import { TransitionLink } from '../../../../lib/view-transitions';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('myWork.goals');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const tone = (c: string | null): 'green' | 'amber' | 'red' | 'gray' =>
  c === 'on_track' ? 'green' : c === 'at_risk' ? 'amber' : c === 'off_track' ? 'red' : 'gray';

/** "My goals": objectives the caller owns, or whose key results they own. */
export default async function MyGoalsPage({ searchParams }: { searchParams: Search }) {
  const [t, tg, f, session, sp] = await Promise.all([
    getTranslations('myWork.goals'),
    getTranslations('goals'),
    getFormat(),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'goal.read'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const raw = Array.isArray(sp.view) ? sp.view[0] : sp.view;
  const view = raw === 'all' ? 'all' : 'open';
  const result = await load(async () => (await getMyWorkApi()).myGoals({ view }));
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  const { items } = result.data;
  return (
    <>
      {head}
      <div className="mw-bar">
        <nav className="row" aria-label={t('viewLabel')} style={{ gap: 6 }}>
          {(['open', 'all'] as const).map((v) => (
            <TransitionLink
              key={v}
              className="chip"
              href={v === 'open' ? '/me/goals' : '/me/goals?view=all'}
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
          <EmptyState icon="target" title={t('emptyTitle')} description={t('emptyText')} />
        </Card>
      ) : (
        <ul className="gl-list" data-testid="my-goal-list">
          {items.map((o) => (
            <li key={o.id}>
              <Card className="gl-card" data-testid="my-goal">
                <div className="row between wrap">
                  <h2 className="h3">
                    <Link href={`/goals/${o.id}`} dir="auto">
                      {o.title}
                    </Link>
                  </h2>
                  <span className="gl-meta">
                    <Badge tone={o.status === 'active' ? 'dark' : 'gray'}>
                      {tg(`status.${o.status}`)}
                    </Badge>
                    {o.confidence ? (
                      <Badge tone={tone(o.confidence)}>
                        {tg(`confidence.${o.confidence}` as 'confidence.on_track')}
                      </Badge>
                    ) : null}
                  </span>
                </div>
                <Progress
                  value={percent(o.progress) / 100}
                  label={tg('progressOf', { title: o.title })}
                />
                <div className="gl-meta muted">
                  <span>
                    {o.progress === null ? tg('noKeyResults') : f.pct(percent(o.progress) / 100)}
                  </span>
                  <span>
                    {o.relation === 'owner' ? t('relationOwner') : t('relationKeyResult')}
                  </span>
                  <span>{o.department?.name ?? tg('wholeOrganization')}</span>
                  <span>
                    {f.date(o.periodStart)} – {f.date(o.periodEnd)}
                  </span>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
