'use client';

import { useTranslations } from 'next-intl';
import { Badge, Card, EmptyState } from '@plan/ui';
import type { CapabilityState, StudioAccount } from '../../lib/api/publishing';

const TONE = { verified: 'green', not_verified: 'amber', unsupported: 'gray' } as const;
const KEYS = ['messages', 'comments'] as const;

export function StudioInboxView({ accounts }: { accounts: StudioAccount[] }) {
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
