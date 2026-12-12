import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { TimesheetPanel } from '../../../../components/timesheets/timesheet-panel';
import { shiftWeek, weekStartOf } from '../../../../lib/api/timesheets';
import { getTimesheetsApi } from '../../../../lib/api/timesheets.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('timesheets');
  return { title: t('title') };
}

export default async function MyTimesheetsPage({
  searchParams,
}: {
  searchParams: Promise<{ week?: string }>;
}) {
  const [t, session, sp] = await Promise.all([
    getTranslations('timesheets'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  const permissions = session.permissions;
  if (
    !hasPermission(permissions, 'timesheet.log') &&
    !hasPermission(permissions, 'timesheet.submit')
  )
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const requested = /^\d{4}-\d{2}-\d{2}$/.test(sp.week ?? '') ? (sp.week as string) : undefined;
  const periodStart = weekStartOf(requested ?? new Date().toISOString().slice(0, 10));
  const result = await load(async () => (await getTimesheetsApi()).period(periodStart));
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  const canReview =
    hasPermission(permissions, 'timesheet.read') || hasPermission(permissions, 'timesheet.approve');
  return (
    <>
      {head}
      <TimesheetPanel
        view={result.data}
        mode="own"
        prevHref={`/me/timesheets?week=${shiftWeek(periodStart, -1)}`}
        nextHref={`/me/timesheets?week=${shiftWeek(periodStart, 1)}`}
        reviewHref={canReview ? '/me/timesheets/review' : null}
        canSubmit={hasPermission(permissions, 'timesheet.submit')}
      />
    </>
  );
}
