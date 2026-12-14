'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@plan/ui';
import type { DailyReport } from '../../lib/api/daily-reports';
import { DailyReportDialog } from './report-dialog';

/** The buttons in the employee home header (reference `empHome`): write the daily report. */
export function HomeActions({
  date,
  report,
  canReport,
}: {
  date: string;
  report: DailyReport | null;
  canReport: boolean;
}) {
  const t = useTranslations('dailyReport');
  const [reportOpen, setReportOpen] = useState(false);
  if (!canReport) return null;
  return (
    <div className="row wrap" style={{ gap: 8 }}>
      <Button
        variant="dark"
        icon="edit"
        onClick={() => setReportOpen(true)}
        data-testid="head-report"
      >
        {t('card.button')}
      </Button>
      <DailyReportDialog
        date={date}
        initial={report}
        open={reportOpen}
        onClose={() => setReportOpen(false)}
      />
    </div>
  );
}
