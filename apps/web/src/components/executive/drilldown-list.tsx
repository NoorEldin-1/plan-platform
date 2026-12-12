import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState } from '@plan/ui';
import type { Drilldown, DrilldownMetric } from '../../lib/api/executive';
import { getFormat } from '../../lib/server-format';
import { formatMoneyExact } from '../planning/planning-logic';
import { isOver } from './executive-logic';

/** The records behind a metric: each row links to the record itself (the target page re-checks access). */
export async function DrilldownList({
  metric,
  data,
  locale,
}: {
  metric: DrilldownMetric;
  data: Drilldown;
  locale: string;
}) {
  const [t, f] = await Promise.all([getTranslations('executive'), getFormat()]);
  const ar = locale === 'ar';
  const day = (v: string) => f.date(v, { dateStyle: 'medium' });
  if (data.items.length === 0) {
    return (
      <Card>
        <EmptyState
          icon="inbox"
          title={t('drilldown.emptyTitle')}
          description={t('drilldown.emptyText')}
        />
      </Card>
    );
  }
  return (
    <Card
      data-testid="drilldown"
      title={t('drilldown.total', { count: f.num(data.total) })}
      sub={
        data.total > data.items.length
          ? t('drilldown.showing', { count: f.num(data.items.length) })
          : undefined
      }
    >
      <ul className="ex-exceptions">
        {data.items.map((i) => {
          const title = ar && i.titleAr ? i.titleAr : i.title;
          return (
            <li key={i.id}>
              <Link href={i.href} className="ex-exrow" data-testid="drilldown-row">
                <span className="ex-exmain">
                  <b>{title}</b>
                  <span className="muted">
                    {[
                      i.projectCode,
                      i.dueDate ? t('drilldown.due', { date: day(i.dueDate) }) : null,
                      i.at ? t('drilldown.at', { date: day(i.at) }) : null,
                      i.ageDays !== null && metric === 'overdue-tasks'
                        ? t('drilldown.daysLate', { days: f.num(i.ageDays) })
                        : null,
                      i.ageDays !== null && metric === 'pending-approvals'
                        ? t('drilldown.waiting', { days: f.num(i.ageDays) })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {i.money ? (
                    <span className="num">
                      {t('drilldown.money', {
                        actual: formatMoneyExact(i.money.actual, i.money.currency, f.intlLocale),
                        planned: formatMoneyExact(i.money.planned, i.money.currency, f.intlLocale),
                        variance: formatMoneyExact(
                          i.money.variance,
                          i.money.currency,
                          f.intlLocale,
                        ),
                      })}
                      {isOver(i.money.variance) ? ` · ${t('budget.over')}` : ''}
                    </span>
                  ) : null}
                </span>
                <span className="ex-badges">
                  {i.onTime === true ? <Badge tone="green">{t('drilldown.onTime')}</Badge> : null}
                  {i.onTime === false ? <Badge tone="red">{t('drilldown.late')}</Badge> : null}
                  {i.escalated ? <Badge tone="red">{t('drilldown.escalated')}</Badge> : null}
                  {i.overdue ? <Badge tone="amber">{t('drilldown.overdue')}</Badge> : null}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
