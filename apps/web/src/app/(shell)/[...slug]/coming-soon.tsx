'use client';

import { useTranslations } from 'next-intl';
import { EmptyState } from '@plan/ui';
import { RouteGuard } from '../../../components/shell/route-guard';
import type { PermissionRequirement } from '../../../lib/permissions';
import { TransitionLink } from '../../../lib/view-transitions';

export function ComingSoon({
  path,
  permission,
}: {
  path: string;
  permission: PermissionRequirement;
}) {
  const t = useTranslations('states');
  return (
    <RouteGuard permission={permission}>
      <div className="hm-pg">
        <div className="page-head">
          <div>
            <h1>{t('comingSoonTitle')}</h1>
            <p className="mono muted">{path}</p>
          </div>
        </div>
        <EmptyState
          icon="clock"
          title={t('comingSoonHeading')}
          description={t('comingSoonText')}
          action={
            <TransitionLink className="btn btn-dark" href="/dashboard">
              {t('goDashboard')}
            </TransitionLink>
          }
        />
      </div>
    </RouteGuard>
  );
}
