import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { LeaveView } from '../../../../components/workload/leave-view';
import '../../../../components/workload/workload.css';
import { getCapacityApi } from '../../../../lib/api/capacity.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('leave');
  return { title: t('title') };
}

/** "My leave" (task 3.10): the member's own requests. The API only returns what the caller may see. */
export default async function MyLeavePage() {
  const [t, session] = await Promise.all([getTranslations('leave'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'timesheet.log')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const result = await load(async () => {
    const api = await getCapacityApi();
    return (await api.listLeave({ mine: 'true' })).items;
  });
  if (result.kind !== 'ok') {
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
  return (
    <>
      {head}
      <LeaveView entries={result.data} />
    </>
  );
}
