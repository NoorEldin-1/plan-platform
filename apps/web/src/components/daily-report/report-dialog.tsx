'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Modal } from '@plan/ui';
import type { DailyReport } from '../../lib/api/daily-reports';
import { DailyReportForm } from './report-form';

/** The daily report form in a dialog (dashboard card and header button). */
export function DailyReportDialog({
  date,
  initial,
  open,
  onClose,
}: {
  date: string;
  initial: DailyReport | null;
  open: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('dailyReport');
  // A fresh form every time the dialog opens, so a cancelled edit never lingers.
  const [round, setRound] = useState(0);
  return (
    <Modal
      open={open}
      title={t('title')}
      onClose={() => {
        setRound((r) => r + 1);
        onClose();
      }}
      width="560px"
    >
      <DailyReportForm
        key={round}
        date={date}
        initial={initial}
        onSaved={(next) => {
          if (next.report?.status === 'submitted') onClose();
        }}
        onCancel={onClose}
      />
    </Modal>
  );
}
