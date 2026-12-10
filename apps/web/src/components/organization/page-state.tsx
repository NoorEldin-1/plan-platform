'use client';

import { useTranslations } from 'next-intl';
import { ErrorState, NoAccessState } from '@plan/ui';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

export function LoadFailed() {
  const t = useTranslations('org.common');
  const router = useRouter();
  return (
    <ErrorState
      title={t('loadFailed')}
      description={t('loadFailedText')}
      retryLabel={t('retry')}
      onRetry={() => router.refresh()}
    />
  );
}

export function NoAccess() {
  const t = useTranslations('states');
  return <NoAccessState title={t('noAccessTitle')} description={t('noAccessText')} />;
}

export function PageHead({
  title,
  sub,
  actions,
}: {
  title: string;
  sub: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        <p className="muted">{sub}</p>
      </div>
      {actions ? <div className="row wrap">{actions}</div> : null}
    </div>
  );
}
