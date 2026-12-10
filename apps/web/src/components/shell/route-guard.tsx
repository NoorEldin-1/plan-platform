'use client';

import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { NoAccessState } from '@plan/ui';
import type { PermissionRequirement } from '../../lib/permissions';
import { usePermissions } from '../../lib/session-context';

/** Renders the no-access state instead of children when the session lacks the required permission(s) (any-of). */
export function RouteGuard({
  permission,
  children,
}: {
  permission?: PermissionRequirement;
  children: ReactNode;
}) {
  const { can } = usePermissions();
  const t = useTranslations('states');
  if (can(permission)) return <>{children}</>;
  return (
    <>
      <h1 className="sr-only">{t('noAccessTitle')}</h1>
      <NoAccessState title={t('noAccessTitle')} description={t('noAccessText')} />
    </>
  );
}
