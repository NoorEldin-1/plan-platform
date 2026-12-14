'use client';

import { useTranslations } from 'next-intl';
import { Badge, Card, EmptyState } from '@plan/ui';
import type { CapabilityState, StudioAccount } from '../../lib/api/publishing';
import { StudioInboxConversations, type InboxMember } from './studio-inbox-conversations';
import type { InboxFilter, InboxList, InboxSync } from '../../lib/api/studio-inbox';

const TONE = { verified: 'green', not_verified: 'amber', unsupported: 'gray' } as const;
const KEYS = ['messages', 'comments'] as const;

export interface InboxConversationsData {
  list: InboxList;
  sync: InboxSync[];
  members: InboxMember[];
  status: InboxFilter;
  accountId: string;
}

export function StudioInboxView({
  accounts,
  conversations,
}: {
  accounts: StudioAccount[];
  /** Present when the `studio.inbox` feature is on for the organization. */
  conversations?: InboxConversationsData;
}) {
  const t = useTranslations('studioPublishing.inbox');
  const tc = useTranslations('studioPublishing.common');
  if (accounts.length === 0) {
    return <EmptyState icon="inbox" title={t('empty')} description={t('emptyText')} />;
  }
  const stateLabel = (s: CapabilityState) =>
    s === 'verified' ? t('verified') : s === 'unsupported' ? t('unsupported') : t('notVerified');
  return (
    <>
      {accounts.some((a) => a.testMode) ? (
        <div className="sp-banner" role="note">
          <Badge tone="amber">{tc('testMode')}</Badge> {tc('testModeBanner')}
        </div>
      ) : null}
      {conversations ? (
        <StudioInboxConversations accounts={accounts} {...conversations} />
      ) : (
        <div className="sp-banner" role="note" data-testid="inbox-feature-off">
          {t('featureOff')}
        </div>
      )}
      <h2 className="h3">{t('readiness')}</h2>
      <div className="grid g2" role="list" aria-label={t('accountsLabel')}>
        {accounts.map((a) => (
          <Card key={a.id} role="listitem" data-testid="inbox-account">
            <div
              className="row"
              style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}
            >
              <h2 className="h3" style={{ margin: 0 }}>
                {a.displayName}
              </h2>
              <span className="row">
                {a.testMode ? <Badge tone="amber">{tc('testMode')}</Badge> : null}
                <Badge tone={a.status === 'connected' ? 'green' : 'red'}>
                  {a.status === 'connected'
                    ? t('connected')
                    : a.status === 'disconnected'
                      ? t('disconnected')
                      : t('reauthorize')}
                </Badge>
              </span>
            </div>
            <p className="muted">
              {a.provider} · {a.accountType}
            </p>
            <ul
              aria-label={t('readiness')}
              style={{ margin: 0, paddingInlineStart: 0, listStyle: 'none' }}
            >
              {KEYS.map((k) => {
                const state: CapabilityState = a.capabilities?.capabilities[k] ?? 'not_verified';
                return (
                  <li
                    key={k}
                    data-testid={`inbox-${k}`}
                    data-state={state}
                    style={{ marginBlockEnd: 8 }}
                  >
                    <strong>{t(k)}</strong> <Badge tone={TONE[state]}>{stateLabel(state)}</Badge>
                    <div className="muted">
                      {state === 'verified'
                        ? t('verifiedEmpty')
                        : state === 'unsupported'
                          ? t('unsupportedText')
                          : t('notVerifiedText')}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        ))}
      </div>
    </>
  );
}
