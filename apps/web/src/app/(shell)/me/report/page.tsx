import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Badge, Card } from '@plan/ui';
import '../../../../components/daily-report/daily-report.css';
import { DailyReportForm } from '../../../../components/daily-report/report-form';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getDailyReportsApi } from '../../../../lib/api/daily-reports.server';
import { hasPermission } from '../../../../lib/permissions';
import { getFormat } from '../../../../lib/server-format';
import { getSession } from '../../../../lib/session';
import { TransitionLink } from '../../../../lib/view-transitions';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dailyReport');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const TONE = { submitted: 'green', draft: 'amber', missing: 'gray' } as const;

/** "Daily report": write and submit today's report (or one of the last two days). */
export default async function DailyReportPage({ searchParams }: { searchParams: Search }) {
  const [t, f, session, sp] = await Promise.all([
    getTranslations('dailyReport'),
    getFormat(),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'daily_report.submit'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const raw = Array.isArray(sp.date) ? sp.date[0] : sp.date;
  const date = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
  const result = await load(async () => (await getDailyReportsApi()).mine(date));
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  const { report, today, recent } = result.data;
  const shown = result.data.date;
  return (
    <>
      {head}
      <nav className="dr-days" aria-label={t('daysLabel')}>
        {recent.slice(0, 3).map((d) => (
          <TransitionLink
            key={d.date}
            className="chip"
            href={d.date === today ? '/me/report' : `/me/report?date=${d.date}`}
            aria-current={d.date === shown ? 'page' : undefined}
            data-testid={`report-day-${d.date}`}
          >
            {d.date === today ? t('today') : f.date(d.date, { weekday: 'short', day: 'numeric' })}{' '}
            <Badge tone={TONE[d.status]}>{t(`status.${d.status}`)}</Badge>
          </TransitionLink>
        ))}
      </nav>
      <Card title={f.date(shown, { weekday: 'long', month: 'long', day: 'numeric' })}>
        <DailyReportForm
          key={`${shown}:${report?.version ?? 0}`}
          date={shown}
          initial={report}
          editable={result.data.editable}
        />
      </Card>
    </>
  );
}
