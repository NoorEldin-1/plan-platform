'use client';

import { useTranslations } from 'next-intl';
import { Segmented } from '@plan/ui';

export function DashboardPeriod() {
  const t = useTranslations('dashboard.periods');
  return (
    <Segmented
      aria-label={t('label')}
      defaultValue="today"
      items={[
        { value: 'today', label: t('today') },
        { value: 'daily', label: t('daily') },
        { value: 'weekly', label: t('weekly') },
        { value: 'monthly', label: t('monthly') },
      ]}
    />
  );
}
