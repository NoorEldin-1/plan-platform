'use client';

import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { ErrorState } from '@plan/ui';

/** Shared body of error.tsx boundaries: the reference error state with retry. */
export function ErrorView({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations('states');
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div className="hm-pg">
      <h1 className="sr-only">{t('errorTitle')}</h1>
      <ErrorState
        title={t('errorTitle')}
        description={error.digest ? `${t('errorText')} (${error.digest})` : t('errorText')}
        onRetry={reset}
        retryLabel={t('retry')}
      />
    </div>
  );
}
