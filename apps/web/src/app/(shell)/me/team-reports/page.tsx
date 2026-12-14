import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState } from '@plan/ui';
import '../../../../components/daily-report/daily-report.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getDailyReportsApi } from '../../../../lib/api/daily-reports.server';
import { hasPermission } from '../../../../lib/permissions';
import { getFormat } from '../../../../lib/server-format';
import { getSession } from '../../../../lib/session';
import { TransitionLink } from '../../../../lib/view-transitions';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dailyReport.team');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const TONE = { submitted: 'green', draft: 'amber', missing: 'gray' } as const;

/** The manager's view of daily reports: who has submitted for a day, and what they wrote (drafts stay private). */
export default async function TeamReportsPage({ searchParams }: { searchParams: Search }) {
  const [t, td, f, session, sp] = await Promise.all([
    getTranslations('dailyReport.team'),
    getTranslations('dailyReport'),
    getFormat(),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'daily_report.read'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const raw = Array.isArray(sp.date) ? sp.date[0] : sp.date;
  const date = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
  const result = await load(async () => (await getDailyReportsApi()).team(date));
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  const { items, today, submitted, total, truncated } = result.data;
  const shown = result.data.date;
  const days = [0, 1, 2, 3, 4].map((n) =>
    new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10),
  );
  return (
    <>
      {head}
      <nav className="dr-days" aria-label={td('daysLabel')}>
        {days.map((d) => (
          <TransitionLink
            key={d}
            className="chip"
            href={d === today ? '/me/team-reports' : `/me/team-reports?date=${d}`}
            aria-current={d === shown ? 'page' : undefined}
          >
            {d === today ? td('today') : f.date(d, { weekday: 'short', day: 'numeric' })}
          </TransitionLink>
        ))}
      </nav>
      <p className="mw-count muted" role="status" data-testid="team-report-count">
        {t('count', { submitted: f.num(submitted), total: f.num(total) })}
      </p>
      {items.length === 0 ? (
        <Card>
          <EmptyState icon="users" title={t('emptyTitle')} description={t('emptyText')} />
        </Card>
      ) : (
        <Card>
          <ul className="dr-people" aria-label={t('listLabel')} data-testid="team-report-list">
            {items.map((i) => (
              <li key={i.membershipId} className="dr-person" data-testid="team-report">
                <div className="dr-person-head">
                  <b dir="auto">{i.displayName}</b>
                  <Badge tone={TONE[i.status]} dot>
                    {td(`status.${i.status}`)}
                  </Badge>
                  {i.report?.hasBlocker ? <Badge tone="red">{t('hasBlocker')}</Badge> : null}
                  {i.report?.minutesLogged != null ? (
                    <span className="muted">{f.mins(i.report.minutesLogged)}</span>
                  ) : null}
                </div>
                {i.report ? (
                  <>
                    <div>
                      <div className="dr-label">{td('fields.accomplished')}</div>
                      <p className="dr-text" dir="auto">
                        {i.report.accomplished}
                      </p>
                    </div>
                    {i.report.planNext ? (
                      <div>
                        <div className="dr-label">{td('fields.planNext')}</div>
                        <p className="dr-text" dir="auto">
                          {i.report.planNext}
                        </p>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {truncated ? <p className="hint">{t('truncated')}</p> : null}
    </>
  );
}
