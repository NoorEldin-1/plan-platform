'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button } from '@plan/ui';
import type { DailyReport } from '../../lib/api/daily-reports';
import { useFormat } from '../../lib/use-format';
import { DailyReportDialog } from './report-dialog';

/** The "Daily report" card of the employee home (reference `empHome`): status plus a button that opens the form. */
export function DailyReportCard({
  date,
  report,
  timeZone,
  extra,
}: {
  date: string;
  report: DailyReport | null;
  /** The organization's zone: the submit time is shown on its clock. */
  timeZone?: string;

  /** Further actions that belong on the same card (the blocker button). */
  extra?: React.ReactNode;
}) {
  const t = useTranslations('dailyReport');
  const f = useFormat();
  const [open, setOpen] = useState(false);
  const done = report?.status === 'submitted';
  return (
    <section className="card" data-testid="home-daily-report">
      <div className="card-head">
        <div>
          <h2 className="h3">{t('card.title')}</h2>
          <div className="sub">
            {done && report?.submittedAt
              ? t('card.submittedAt', { time: f.time(report.submittedAt, timeZone) })
              : report
                ? t('card.draft')
                : t('card.notSubmitted')}
          </div>
        </div>
        {done ? (
          <Badge tone="green" dot>
            {t('card.done')}
          </Badge>
        ) : (
          <Badge tone="amber" dot>
            {t('card.pending')}
          </Badge>
        )}
      </div>
      <div className="row wrap" style={{ gap: 8 }}>
        <Button
          variant={done ? undefined : 'dark'}
          icon="edit"
          onClick={() => setOpen(true)}
          data-testid="daily-report-open"
        >
          {done ? t('card.edit') : t('card.write')}
        </Button>
        {extra}
      </div>
      <DailyReportDialog date={date} initial={report} open={open} onClose={() => setOpen(false)} />
    </section>
  );
}
