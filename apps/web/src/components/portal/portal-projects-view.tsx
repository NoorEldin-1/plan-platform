'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Card, EmptyState } from '@plan/ui';
import type { PortalProjectSummary } from '../../lib/api/portal';
import { useFormat } from '../../lib/use-format';

export function PortalProjectsView({ projects }: { projects: PortalProjectSummary[] }) {
  const t = useTranslations('portal.projects');
  const ts = useTranslations('portal.status');
  const f = useFormat();
  const ar = useLocale() === 'ar';
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">{t('sub')}</p>
        </div>
      </div>
      {projects.length === 0 ? (
        <EmptyState icon="folder" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <ul className="pt-list" aria-label={t('listLabel')}>
          {projects.map((p) => (
            <li key={p.id}>
              <Link
                href={`/portal/projects/${p.id}`}
                className="pt-link"
                data-testid="portal-project"
              >
                <Card className="pt-item">
                  <div className="row between wrap">
                    <h2 className="h3" style={{ margin: 0 }}>
                      {ar && p.titleAr ? p.titleAr : p.title}
                    </h2>
                    <Badge>{ts(p.status)}</Badge>
                  </div>
                  <p className="muted" style={{ margin: 0 }}>
                    {t('dates', { start: f.dateLong(p.startDate), end: f.dateLong(p.targetDate) })}
                  </p>
                  {p.pendingApprovals > 0 ? (
                    <Badge tone="amber">{t('pending', { count: p.pendingApprovals })}</Badge>
                  ) : null}
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
