'use client';

import { useTranslations } from 'next-intl';
import { EmptyState } from '@plan/ui';
import { TransitionLink } from '../lib/view-transitions';

export function NotFoundView() {
  const t = useTranslations('states');
  return (
    <div className="hm-pg">
      <h1 className="sr-only">{t('notFoundTitle')}</h1>
      <EmptyState
        icon="search"
        title={t('notFoundTitle')}
        description={t('notFoundText')}
        action={
          <TransitionLink className="btn btn-dark" href="/dashboard">
            {t('goDashboard')}
          </TransitionLink>
        }
      />
    </div>
  );
}
