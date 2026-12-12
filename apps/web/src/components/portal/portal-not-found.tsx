'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { EmptyState } from '@plan/ui';

/** A project that does not exist and one the client may not open look exactly the same. */
export function PortalProjectNotFound() {
  const t = useTranslations('portal.project');
  return (
    <>
      <h1 className="sr-only">{t('notFoundTitle')}</h1>
      <EmptyState
        icon="folder"
        title={t('notFoundTitle')}
        description={t('notFoundText')}
        action={<Link href="/portal">{t('back')}</Link>}
      />
    </>
  );
}
