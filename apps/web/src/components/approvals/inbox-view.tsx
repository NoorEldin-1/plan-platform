'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Avatar, Badge, Button, Card, EmptyState, Icon } from '@plan/ui';
import type { InboxItem } from '../../lib/api/approvals';
import type { ContentApprovalSummary } from '../../lib/api/content-approvals';
import { useFormat } from '../../lib/use-format';
import { RelTime } from '../rel-time';
import { DecideDialog } from './decide-dialog';
import type { DecisionKind } from '../../lib/api/approvals';
import { shortId } from './labels';
import { Select } from '../controls';
import { localizeSubject, useRequestLabel, useResourceTypeLabel } from './resource-type';

export interface InboxFilters {
  overdue: boolean;
  resourceType: string;
  cursor: string;
}

export function InboxView({
  items,
  nextCursor,
  filters,
  resourceTypes,
  contentSummaries = [],
}: {
  items: InboxItem[];
  nextCursor: string | null;
  filters: InboxFilters;
  resourceTypes: string[];
  /** Descriptions of the content entries (the exact-version preview is one click away). */
  contentSummaries?: ContentApprovalSummary[];
}) {
  const t = useTranslations('approvals');
  const router = useRouter();
  const pathname = usePathname();
  const f = useFormat();
  const [deciding, setDeciding] = useState<{ item: InboxItem; kind: DecisionKind } | null>(null);

  const go = (next: Partial<InboxFilters>) => {
    const merged = { ...filters, cursor: '', ...next };
    const sp = new URLSearchParams();
    if (merged.overdue) sp.set('overdue', 'true');
    if (merged.resourceType) sp.set('resourceType', merged.resourceType);
    if (merged.cursor) sp.set('cursor', merged.cursor);
    router.replace(sp.size ? `${pathname}?${sp}` : pathname);
  };
  const content = new Map(contentSummaries.map((c) => [c.requestId, c]));
  const typeLabel = useResourceTypeLabel();
  const requestLabel = useRequestLabel();
  const locale = useLocale();
  const filtered = filters.overdue || Boolean(filters.resourceType);

  return (
    <>
      <div className="ap-filters">
        <Select
          className="ap-f"
          aria-label={t('inbox.filterType')}
          value={filters.resourceType}
          onChange={(v) => go({ resourceType: v })}
          emptyOption={t('inbox.allTypes')}
          options={resourceTypes.map((rt) => ({ value: rt, label: typeLabel(rt) }))}
          testId="inbox-type"
        />
        <Button
          size="sm"
          aria-pressed={filters.overdue}
          variant={filters.overdue ? 'dark' : 'default'}
          onClick={() => go({ overdue: !filters.overdue })}
          data-testid="filter-overdue"
        >
          {t('inbox.overdueOnly')}
        </Button>
        <span className="ap-count muted" role="status">
          {t('inbox.count', { count: items.length })}
        </span>
      </div>

      {items.length === 0 ? (
        <Card className="ap-card">
          <EmptyState
            icon="inbox"
            title={filtered ? t('inbox.emptyFilteredTitle') : t('inbox.emptyTitle')}
            description={filtered ? t('inbox.emptyFilteredText') : t('inbox.emptyText')}
          />
        </Card>
      ) : (
        <ul className="ap-list" aria-label={t('inbox.listLabel')} data-testid="inbox-list">
          {items.map((item) => {
            const submitter =
              item.request.submitter.displayName ?? shortId(item.request.submitter.membershipId);
            const summary = content.get(item.request.id);
            const subject = item.request.subject
              ? localizeSubject(item.request.subject, locale)
              : null;
            return (
              <li
                key={`${item.request.id}:${item.step.id}:${item.approverMembershipId}`}
                className="ap-row"
                data-testid="inbox-item"
                data-request-id={item.request.id}
              >
                <div className="ap-row-main" style={{ cursor: 'default' }}>
                  <Avatar name={submitter} decorative />
                  <div className="ap-row-body">
                    <Link
                      className="ap-row-title ap-link"
                      href={
                        summary
                          ? `/approvals/content/${item.request.id}`
                          : `/approvals/requests/${item.request.id}`
                      }
                      data-testid="inbox-open"
                    >
                      {summary ? (
                        <span dir="auto">{summary.title}</span>
                      ) : (
                        <span dir="auto">{requestLabel(item.request)}</span>
                      )}
                    </Link>
                    <div className="ap-row-meta muted">
                      <span>{t('inbox.from', { name: submitter })}</span>
                      <Badge tone="gray">
                        {t('revisionShort', { n: item.request.resourceRevision })}
                      </Badge>
                      <span className="ap-stage" dir="auto">
                        {subject ? subject.detail : item.step.name}
                      </span>
                      {subject ? (
                        <Link
                          className="ap-link"
                          href={subject.link}
                          data-testid="inbox-subject-link"
                        >
                          {t('inbox.openResource')}
                        </Link>
                      ) : null}
                      {summary ? (
                        <>
                          <Badge tone="blue" data-testid="inbox-content-kind">
                            {t('content.inboxKind')}
                          </Badge>
                          <span dir="auto">
                            {t('content.inboxMeta', {
                              brand: summary.brandName,
                              n: summary.versionNo,
                              channels: summary.channels.length,
                            })}
                          </span>
                        </>
                      ) : null}
                      {item.viaDelegationId ? (
                        <Badge tone="violet" data-testid="via-delegation">
                          {t('inbox.viaDelegation')}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                  <div className="ap-row-time">
                    <span className="muted">
                      <RelTime at={item.assignedAt} />
                    </span>
                    {item.step.dueAt ? (
                      <span className={`ap-due${item.step.overdue ? ' late' : ''}`}>
                        <Icon name="clock" size={13} />
                        {item.step.overdue ? t('inbox.overdue') : t('inbox.due')}{' '}
                        {f.date(item.step.dueAt)}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="ap-row-act">
                  {(['approve', 'request_changes', 'reject'] as const).map((k) => (
                    <Button
                      key={k}
                      size="sm"
                      variant={k === 'approve' ? 'dark' : 'default'}
                      icon={k === 'approve' ? 'check' : k === 'reject' ? 'x' : 'edit'}
                      onClick={() => setDeciding({ item, kind: k })}
                      data-testid={`inbox-${k}`}
                    >
                      {t(`decide.kind.${k}`)}
                    </Button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {nextCursor ? (
        <div className="row" style={{ justifyContent: 'center', marginTop: 16 }}>
          <Button onClick={() => go({ cursor: nextCursor })}>{t('loadMore')}</Button>
        </div>
      ) : null}

      {deciding ? (
        <DecideDialog
          title={t('decide.title', {
            name:
              content.get(deciding.item.request.id)?.title ?? requestLabel(deciding.item.request),
          })}
          initial={deciding.kind}
          target={{
            requestId: deciding.item.request.id,
            resourceRevision: deciding.item.request.resourceRevision,
            stepId: deciding.item.step.id,
            onBehalfOf: deciding.item.viaDelegationId ? deciding.item.approverMembershipId : null,
          }}
          onClose={() => setDeciding(null)}
        />
      ) : null}
    </>
  );
}
