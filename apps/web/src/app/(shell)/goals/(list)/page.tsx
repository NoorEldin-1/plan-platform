import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Card, EmptyState } from '@plan/ui';
import { GoalFilters } from '../../../../components/goals/goal-filters';
import { ObjectiveButton } from '../../../../components/goals/goal-forms';
import { goalOptions } from '../../../../components/goals/goal-options.server';
import { goalSummary } from '../../../../components/goals/goals-logic';
import { ObjectiveList } from '../../../../components/goals/objective-views';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import type { ObjectiveStatus } from '../../../../lib/api/goals';
import { getGoalsApi } from '../../../../lib/api/workspace.server';
import { hasPermission } from '../../../../lib/permissions';
import { getFormat } from '../../../../lib/server-format';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('goals');
  return { title: t('title') };
}

const STATUSES = ['active', 'draft', 'closed', 'all'];
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Goals / OKRs (task 3.13). The list only holds objectives of departments the caller may read. Without a status
 * filter closed goals are left out.
 */
export default async function GoalsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [t, f, session, sp, locale] = await Promise.all([
    getTranslations('goals'),
    getFormat(),
    getSession(),
    searchParams,
    getLocale(),
  ]);
  const plain = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'goal.read')) {
    return (
      <>
        {plain}
        <NoAccess />
      </>
    );
  }
  const one = (k: string): string => {
    const v = sp[k];
    return (Array.isArray(v) ? v[0] : v) ?? '';
  };
  const values = {
    status: STATUSES.includes(one('status')) ? one('status') : '',
    departmentId: ID.test(one('departmentId')) ? one('departmentId') : '',
    q: one('q').trim().slice(0, 120),
  };
  const filtered = Object.values(values).some((v) => v !== '');
  const [result, options] = await Promise.all([
    load(async () =>
      (await getGoalsApi()).list({
        ...(values.status ? { status: values.status as ObjectiveStatus | 'all' } : {}),
        ...(values.departmentId ? { departmentId: values.departmentId } : {}),
        ...(values.q ? { q: values.q } : {}),
      }),
    ),
    goalOptions(locale === 'ar'),
  ]);
  if (result.kind !== 'ok') {
    return (
      <>
        {plain}
        {result.kind === 'noAccess' || result.kind === 'notFound' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
  const items = values.status
    ? result.data.items
    : result.data.items.filter((o) => o.status !== 'closed');
  const sum = goalSummary(items);
  const tiles: [string, string, string?][] = [
    [t('summary.active'), f.num(sum.active)],
    [t('summary.average'), sum.average === null ? '–' : f.pct(sum.average / 100)],
    [t('summary.onTrack'), f.num(sum.onTrack)],
    [t('summary.behind'), f.num(sum.behind), sum.behind > 0 ? 'amber' : undefined],
    [t('summary.late'), f.num(sum.late), sum.late > 0 ? 'red' : undefined],
  ];
  return (
    <>
      <PageHead
        title={t('title')}
        sub={t('sub')}
        actions={
          result.data.canCreate ? (
            <ObjectiveButton
              departments={options.departments}
              projects={options.projects}
              parents={result.data.items
                .filter((o) => o.status !== 'closed')
                .map((o) => ({ id: o.id, label: o.title }))}
            />
          ) : null
        }
      />
      <div className="stack">
        {sum.active > 0 ? (
          <Card>
            <dl className="gl-summary" data-testid="goal-summary">
              {tiles.map(([label, value, tone]) => (
                <div key={label} data-tone={tone}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </Card>
        ) : null}
        <GoalFilters
          key={JSON.stringify(values)}
          values={values}
          departments={options.departments}
        />
        {items.length ? (
          <ObjectiveList items={items} />
        ) : filtered ? (
          <EmptyState
            icon="target"
            title={t('noMatchTitle')}
            description={t('noMatchText')}
            action={
              <Link className="btn" href="/goals">
                {t('clearFilters')}
              </Link>
            }
          />
        ) : (
          <EmptyState icon="target" title={t('emptyTitle')} description={t('emptyText')} />
        )}
      </div>
    </>
  );
}
