import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Card } from '@plan/ui';
import { RunsTable } from '../../../../components/automation/runs-table';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { listAllWorkflows } from '../../../../lib/api/automation';
import { getAutomationApi } from '../../../../lib/api/automation.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('automation.failed');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;

/**
 * The failed-run queue (task 4.2): runs that exhausted their retries, were refused, or were blocked by a guard
 * (loop, depth, rate, intake cap). Each opens its timeline, where it can be replayed (intake-cap markers cannot).
 */
export default async function FailedRunsPage({ searchParams }: { searchParams: Search }) {
  const [sp, t, session] = await Promise.all([
    searchParams,
    getTranslations('automation'),
    getSession(),
  ]);
  const head = <PageHead title={t('failed.title')} sub={t('failed.sub')} />;
  if (!hasPermission(session.permissions, ['automation.read', 'automation.manage']))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const raw = Array.isArray(sp.cursor) ? sp.cursor[0] : sp.cursor;
  const cursor = raw?.slice(0, 512) || undefined;
  const [runs, workflows] = await Promise.all([
    load(async () => (await getAutomationApi()).listFailedRuns(cursor ? { cursor } : {})),
    load(async () => listAllWorkflows(await getAutomationApi())),
  ]);
  if (runs.kind === 'noAccess')
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  if (runs.kind !== 'ok')
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  const names = new Map(
    workflows.kind === 'ok' ? workflows.data.items.map((w) => [w.id, w.name] as const) : [],
  );
  return (
    <>
      <nav className="crumbs" aria-label={t('breadcrumb')}>
        <Link href="/automation">{t('title')}</Link>
      </nav>
      {head}
      <Card>
        <RunsTable
          runs={runs.data.items}
          workflowNames={names}
          emptyTitle={t('failed.emptyTitle')}
          emptyText={t('failed.emptyText')}
        />
        {cursor || runs.data.nextCursor ? (
          <div className="row au-pager">
            {cursor ? (
              <Link className="btn btn-sm" href="/automation/failed">
                {t('runs.newest')}
              </Link>
            ) : null}
            {runs.data.nextCursor ? (
              <Link
                className="btn btn-sm"
                href={`/automation/failed?cursor=${encodeURIComponent(runs.data.nextCursor)}`}
              >
                {t('runs.older')}
              </Link>
            ) : null}
          </div>
        ) : null}
      </Card>
    </>
  );
}
