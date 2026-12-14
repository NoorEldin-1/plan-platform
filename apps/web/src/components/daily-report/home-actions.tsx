'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@plan/ui';
import type { DailyReport } from '../../lib/api/daily-reports';
import { FlagBlockerButton } from '../blockers/flag-blocker-button';
import type { BlockerTask } from '../blockers/flag-blocker-dialog';
import { DailyReportDialog } from './report-dialog';

/** The buttons in the employee home header (reference `empHome`): write the daily report. */
export function HomeActions({
  date,
  report,
  canReport,
  blockerTasks,
}: {
  date: string;
  report: DailyReport | null;
  canReport: boolean;
  /** Tasks the person can flag; null hides the button (no task access). */
  blockerTasks: BlockerTask[] | null;
}) {
  const t = useTranslations('dailyReport');
  const [reportOpen, setReportOpen] = useState(false);
  if (!canReport && !blockerTasks) return null;
  return (
    <div className="row wrap" style={{ gap: 8 }}>
      {blockerTasks ? <FlagBlockerButton tasks={blockerTasks} testId="head-blocker" /> : null}
      {canReport ? (
        <>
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
        </>
      ) : null}
    </div>
  );
}
