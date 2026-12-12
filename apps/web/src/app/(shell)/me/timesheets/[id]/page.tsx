import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { TimesheetPanel } from '../../../../../components/timesheets/timesheet-panel';
import { getTimesheetsApi } from '../../../../../lib/api/timesheets.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('timesheets');
  return { title: t('review.detailTitle') };
}

/** One member's week for a reviewer (or the member's own, by id): entries, history and the correction action. */
export default async function TimesheetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, session, { id }] = await Promise.all([
    getTranslations('timesheets'),
    getSession(),
    params,
  ]);
  const head = <PageHead title={t('review.detailTitle')} sub={t('review.detailSub')} />;
  const p = session.permissions;
  if (
    !['timesheet.log', 'timesheet.submit', 'timesheet.read', 'timesheet.approve'].some((k) =>
      hasPermission(p, k),
    )
  )
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const result = await load(async () => (await getTimesheetsApi()).get(id));
  if (result.kind === 'notFound') notFound();
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  return (
    <>
      {head}
      <TimesheetPanel
        view={result.data}
        mode="review"
        prevHref={null}
        nextHref={null}
        reviewHref="/me/timesheets/review"
        canSubmit={false}
      />
    </>
  );
}
