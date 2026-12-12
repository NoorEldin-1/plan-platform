import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Badge, Card, EmptyState } from '@plan/ui';
import type { Timesheet, TimesheetStatus } from '../../lib/api/timesheets';
import { TimesheetStatusBadge } from './status-badge';

const FILTERS: (TimesheetStatus | null)[] = [
  null,
  'submitted',
  'approved',
  'changes_requested',
  'rejected',
  'reopened',
];

/** Review list: who submitted which week, with the status; the detail page holds the actions. */
export function ReviewList({
  items,
  status,
}: {
  items: Timesheet[];
  status: TimesheetStatus | null;
}) {
  const t = useTranslations('timesheets');
  return (
    <div className="stack" data-testid="timesheet-review">
      <nav className="subnav" aria-label={t('review.filters')}>
        {FILTERS.map((f) => (
          <Link
            key={f ?? 'all'}
            className="chip"
            href={f ? `/me/timesheets/review?status=${f}` : '/me/timesheets/review'}
            aria-current={f === status ? 'page' : undefined}
          >
            {f ? t(`status.${f}`) : t('review.all')}
          </Link>
        ))}
      </nav>
      <Card>
        {items.length === 0 ? (
          <EmptyState title={t('review.emptyTitle')} description={t('review.emptyText')} />
        ) : (
          <ul className="stack" aria-label={t('review.title')} data-testid="timesheet-review-list">
            {items.map((x) => (
              <li key={x.id} className="row wrap" style={{ gap: 12 }}>
                <Link href={`/me/timesheets/${x.id}`} data-testid="timesheet-review-link">
                  {x.member.displayName ?? t('review.unknownMember')}
                </Link>
                <bdi>
                  {x.periodStart} – {x.periodEnd}
                </bdi>
                <TimesheetStatusBadge status={x.status} />
                <Badge tone="gray">
                  {t('hoursShort', { hours: (x.totalMinutes / 60).toFixed(2) })}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
