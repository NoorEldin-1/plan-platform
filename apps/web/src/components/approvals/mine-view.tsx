'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button, Card, EmptyState } from '@plan/ui';
import type { ApprovalTemplate, RequestStatus, RequestSummary } from '../../lib/api/approvals';
import { useFormat } from '../../lib/use-format';
import { shortId } from './labels';
import { RequestStatusBadge } from './request-detail';
import { SubmitDialog } from './submit-dialog';
import { useResourceTypeLabel } from './resource-type';
import { Select } from '../controls';

const STATUSES: RequestStatus[] = [
  'pending',
  'changes_requested',
  'approved',
  'rejected',
  'cancelled',
  'superseded',
];

export function MineView({
  items,
  nextCursor,
  status,
  templates,
  canSubmit,
}: {
  items: RequestSummary[];
  nextCursor: string | null;
  status: string;
  templates: ApprovalTemplate[];
  canSubmit: boolean;
}) {
  const t = useTranslations('approvals');
  const typeLabel = useResourceTypeLabel();
  const router = useRouter();
  const pathname = usePathname();
  const f = useFormat();
  const [submitting, setSubmitting] = useState(false);

  const go = (next: { status?: string; cursor?: string }) => {
    const sp = new URLSearchParams();
    const s = next.status ?? status;
    if (s) sp.set('status', s);
    if (next.cursor) sp.set('cursor', next.cursor);
    router.replace(sp.size ? `${pathname}?${sp}` : pathname);
  };

  return (
    <>
      <div className="ap-filters">
        <Select
          className="ap-f"
          aria-label={t('mine.filterStatus')}
          value={status}
          onChange={(v) => go({ status: v })}
          emptyOption={t('mine.allStatuses')}
          options={STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))}
          testId="mine-status"
        />
        <span className="ap-count muted" role="status">
          {t('mine.count', { count: items.length })}
        </span>
        {canSubmit ? (
          <Button
            variant="dark"
            icon="send"
            onClick={() => setSubmitting(true)}
            data-testid="new-request"
          >
            {t('mine.submit')}
          </Button>
        ) : null}
      </div>

      {items.length === 0 ? (
        <Card className="ap-card">
          <EmptyState
            icon="approve"
            title={status ? t('mine.emptyFilteredTitle') : t('mine.emptyTitle')}
            description={status ? t('mine.emptyFilteredText') : t('mine.emptyText')}
          />
        </Card>
      ) : (
        <ul
          className="ap-mine-list"
          style={{ listStyle: 'none', padding: 0, margin: 0 }}
          data-testid="mine-list"
        >
          {items.map((r) => (
            <li key={r.id}>
              <Card className="ap-card ap-mine" data-testid="mine-item" data-status={r.status}>
                <div>
                  <div className="row wrap" style={{ gap: 8 }}>
                    <RequestStatusBadge status={r.status} />
                    <Badge tone="gray">{t('revisionShort', { n: r.resourceRevision })}</Badge>
                  </div>
                  <h2 className="ap-mine-t h3">
                    <Link href={`/approvals/requests/${r.id}`} data-testid="mine-open">
                      {typeLabel(r.resourceType)} · {shortId(r.resourceId)}
                    </Link>
                  </h2>
                  <p className="muted ap-p" style={{ fontSize: 'var(--fs-sm)' }}>
                    {r.templateKey} v{r.templateVersion} · {f.date(r.createdAt)}
                  </p>
                </div>
                {r.currentStep ? <span className="ap-stage">{r.currentStep.name}</span> : null}
                {r.status === 'changes_requested' ? (
                  <div className="ap-fb warn">
                    <span>{t('mine.changesHint')}</span>
                  </div>
                ) : null}
              </Card>
            </li>
          ))}
        </ul>
      )}

      {nextCursor ? (
        <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>
          <Button onClick={() => go({ cursor: nextCursor })}>{t('loadMore')}</Button>
        </div>
      ) : null}

      {submitting ? (
        <SubmitDialog templates={templates} onClose={() => setSubmitting(false)} />
      ) : null}
    </>
  );
}
