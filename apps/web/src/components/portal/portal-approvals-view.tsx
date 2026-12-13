'use client';

import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Card, EmptyState } from '@plan/ui';
import type { PortalApprovalItem, PortalContentItem } from '../../lib/api/portal';
import { useFormat } from '../../lib/use-format';
import { DecisionControls } from './decision-controls';
import { PortalContentList } from './portal-content-view';

export function PortalApprovalsView({
  items,
  contentItems = [],
}: {
  items: PortalApprovalItem[];
  contentItems?: PortalContentItem[];
}) {
  const t = useTranslations('portal.approvals');
  const tp = useTranslations('portal.project');
  const f = useFormat();
  const ar = useLocale() === 'ar';
  const name = (en: string, nameAr: string | null) => (ar && nameAr ? nameAr : en);
  const open = items.filter((i) => i.canDecide);
  const done = items.filter((i) => !i.canDecide);
  const group = (list: PortalApprovalItem[], heading: string, id: string) =>
    list.length > 0 ? (
      <section className="pt-section" aria-labelledby={id}>
        <h2 id={id}>{heading}</h2>
        <ul className="pt-list">
          {list.map((a) => {
            const label = name(a.deliverable.name, a.deliverable.nameAr);
            return (
              <li key={a.requestId}>
                <Card className="pt-item" data-testid="portal-approval">
                  <div className="row between wrap">
                    <h3>{label}</h3>
                    <Badge
                      tone={
                        a.status === 'pending'
                          ? 'amber'
                          : a.status === 'approved'
                            ? 'green'
                            : 'gray'
                      }
                    >
                      {tp(`approvalStatus.${a.status}`)}
                    </Badge>
                  </div>
                  <p className="muted" style={{ margin: 0 }}>
                    <Link href={`/portal/projects/${a.project.id}`}>
                      {name(a.project.title, a.project.titleAr)}
                    </Link>
                    {' · '}
                    {tp('revision', { n: a.revision })}
                    {' · '}
                    {f.dateLong(a.requestedAt)}
                  </p>
                  <DecisionControls approval={a} subject={label} />
                </Card>
              </li>
            );
          })}
        </ul>
      </section>
    ) : null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">{t('sub')}</p>
        </div>
      </div>
      {items.length === 0 && contentItems.length === 0 ? (
        <EmptyState icon="approve" title={t('emptyTitle')} description={t('emptyText')} />
      ) : null}
      {group(open, t('waiting'), 'pt-waiting')}
      {group(done, t('history'), 'pt-history')}
      <PortalContentList items={contentItems} />
    </>
  );
}
