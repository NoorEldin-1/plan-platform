import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Card } from '@plan/ui';
import { RunsTable } from '../../../../../../components/automation/runs-table';
import {
  LoadFailed,
  NoAccess,
  PageHead,
} from '../../../../../../components/organization/page-state';
import { RUN_STATUSES, isRunStatus } from '../../../../../../lib/api/automation';
import { getAutomationApi } from '../../../../../../lib/api/automation.server';
import { hasPermission } from '../../../../../../lib/permissions';
import { getSession } from '../../../../../../lib/session';
import { load } from '../../../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('automation.runs');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';

/** Run history of one workflow (task 4.2); the status filter and the page cursor live in the URL. */
export default async function WorkflowRunsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Search;
}) {
  const [{ id }, sp, t, session] = await Promise.all([
    params,
    searchParams,
    getTranslations('automation'),
    getSession(),
  ]);
  if (!hasPermission(session.permissions, ['automation.read', 'automation.manage']))
    return (
      <>
        <PageHead title={t('runs.title')} sub="" />
        <NoAccess />
      </>
    );
  const statusParam = first(sp.status);
  const status = isRunStatus(statusParam) ? statusParam : undefined;
  const cursor = first(sp.cursor).slice(0, 512) || undefined;
  const [workflow, runs] = await Promise.all([
    load(async () => (await getAutomationApi()).getWorkflow(id)),
    load(async () =>
      (await getAutomationApi()).listRuns({
        workflowId: id,
        ...(status ? { status } : {}),
        ...(cursor ? { cursor } : {}),
      }),
    ),
  ]);
  if (workflow.kind === 'notFound') notFound();
  if (workflow.kind === 'noAccess' || runs.kind === 'noAccess')
    return (
      <>
        <PageHead title={t('runs.title')} sub="" />
        <NoAccess />
      </>
    );
  if (workflow.kind !== 'ok' || runs.kind !== 'ok')
    return (
      <>
        <PageHead title={t('runs.title')} sub="" />
        <LoadFailed />
      </>
    );
  const next = runs.data.nextCursor;
  return (
    <>
      <nav className="crumbs" aria-label={t('breadcrumb')}>
        <Link href="/automation">{t('title')}</Link>
        <span aria-hidden="true"> / </span>
        <Link href={`/automation/${id}`}>{workflow.data.name}</Link>
      </nav>
      <PageHead title={t('runs.title')} sub={t('runs.sub')} />
      <Card>
        <form className="au-filters" method="get" action={`/automation/${id}/runs`}>
          <label className="au-filter">
            <span className="label">{t('runs.status')}</span>
            <select
              className="select"
              name="status"
              defaultValue={status ?? ''}
              data-testid="run-status-filter"
            >
              <option value="">{t('runs.allStatuses')}</option>
              {RUN_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn">
            {t('list.apply')}
          </button>
        </form>
        <RunsTable
          runs={runs.data.items}
          emptyTitle={t('runs.emptyTitle')}
          emptyText={t('runs.emptyText')}
        />
        {cursor || next ? (
          <div className="row au-pager">
            {cursor ? (
              <Link
                className="btn btn-sm"
                href={`/automation/${id}/runs${status ? `?status=${status}` : ''}`}
              >
                {t('runs.newest')}
              </Link>
            ) : null}
            {next ? (
              <Link
                className="btn btn-sm"
                href={`/automation/${id}/runs?${new URLSearchParams({
                  ...(status ? { status } : {}),
                  cursor: next,
                }).toString()}`}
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
