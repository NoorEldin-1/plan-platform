import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../components/organization/page-state';
import { WorkloadView } from '../../../components/workload/workload-view';
import { parsePeriod } from '../../../components/workload/workload-logic';
import '../../../components/workload/workload.css';
import { getCapacityApi } from '../../../lib/api/capacity.server';
import { hasPermission } from '../../../lib/permissions';
import { getSession } from '../../../lib/session';
import { load } from '../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('workload');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;

/**
 * Workload (task 3.10). Managers see the people in their scope, everybody else sees themselves; the API narrows
 * every figure, this page only renders it. The period lives in the URL (default: the current week).
 */
export default async function WorkloadPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('workload'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, ['workload.read', 'timesheet.log'])) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const result = await load(async () => (await getCapacityApi()).workload(parsePeriod(sp)));
  if (result.kind !== 'ok') {
    return (
      <>
        {head}
        {result.kind === 'noAccess' || result.kind === 'notFound' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
  return (
    <>
      {head}
      <WorkloadView data={result.data} />
    </>
  );
}
