import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { PeriodSetting } from '../../../../../components/timesheets/period-setting';
import { ReviewList } from '../../../../../components/timesheets/review-list';
import type { TimesheetStatus } from '../../../../../lib/api/timesheets';
import { getTimesheetsApi } from '../../../../../lib/api/timesheets.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('timesheets');
  return { title: t('review.title') };
}

const STATUSES = ['submitted', 'approved', 'changes_requested', 'rejected', 'reopened'] as const;

/** Manager review: the timesheets of the people on projects the caller may review. */
export default async function TimesheetReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const [t, session, sp] = await Promise.all([
    getTranslations('timesheets'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('review.title')} sub={t('review.sub')} />;
  const p = session.permissions;
  if (!hasPermission(p, 'timesheet.read') && !hasPermission(p, 'timesheet.approve'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const status = (STATUSES as readonly string[]).includes(sp.status ?? '')
    ? (sp.status as TimesheetStatus)
    : undefined;
  const canConfigure = hasPermission(p, 'admin.settings');
  const result = await load(async () => {
    const api = await getTimesheetsApi();
    const [list, settings] = await Promise.all([
      api.review(status ? { status } : {}),
      canConfigure ? api.getSettings() : Promise.resolve(null),
    ]);
    return { list, settings };
  });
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
      {result.data.settings ? <PeriodSetting current={result.data.settings.period} /> : null}
      <ReviewList items={result.data.list.items} status={status ?? null} />
    </>
  );
}
