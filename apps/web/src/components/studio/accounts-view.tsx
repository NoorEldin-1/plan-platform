'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Badge, Button, Card, EmptyState } from '@plan/ui';
import {
  checkAccountAction,
  connectAccountAction,
  disconnectAccountAction,
  reauthorizeAccountAction,
} from '../../app/(shell)/studio/actions';
import {
  CAPABILITY_KEYS,
  capabilityTone,
  safeAuthorizationUrl,
  type ProviderInfo,
  type SocialAccount,
} from '../../lib/api/studio-social';
import { usePermissions } from '../../lib/session-context';
import { useStudioLabels } from './use-labels';
import { useStudioActions } from './use-studio-actions';
import { Select } from '../controls';

interface Props {
  providers: ProviderInfo[];
  accounts: SocialAccount[];
  brands: { id: string; name: string; archived: boolean }[];
}

export function TestModeBadge() {
  const t = useTranslations('studioHub.accounts');
  return (
    <Badge tone="amber" data-testid="test-mode">
      {t('testMode')}
    </Badge>
  );
}

export function AccountsView({ providers, accounts, brands }: Props) {
  const t = useTranslations('studioHub.accounts');
  const labels = useStudioLabels();
  const { can } = usePermissions();
  const { exec } = useStudioActions();
  const manage = can('social.connect_account');
  const [chosenBrand, setChosenBrand] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const activeBrands = brands.filter((b) => !b.archived);
  // a brand that was archived (or removed) since the last render can no longer be chosen
  const brandId = activeBrands.some((b) => b.id === chosenBrand) ? chosenBrand : '';
  const brandName = (id: string | null) =>
    id ? (brands.find((b) => b.id === id)?.name ?? '') : t('noBrand');
  const anyTest = providers.some((p) => p.testMode);

  /** Starts OAuth: the browser leaves for the provider and returns to the callback page. */
  async function start(
    key: string,
    action: ReturnType<typeof connectAccountAction> | ReturnType<typeof reauthorizeAccountAction>,
  ) {
    if (pending) return;
    setPending(key);
    const result = await action;
    if (result.ok) {
      const url = safeAuthorizationUrl(result.data.authorizationUrl);
      if (url) {
        window.location.assign(url);
        return;
      }
      setPending(null);
      await exec(
        Promise.resolve({
          ok: false as const,
          error: { status: 502, code: 'UNSAFE_AUTHORIZATION_URL', message: '' },
        }),
        '',
      );
      return;
    }
    setPending(null);
    await exec(Promise.resolve(result), '');
  }

  async function check(a: SocialAccount) {
    if (pending) return;
    setPending(`k-${a.id}`);
    try {
      await exec(checkAccountAction(a.id), t('checked'));
    } finally {
      setPending(null);
    }
  }

  async function disconnect(a: SocialAccount) {
    if (pending) return;
    setPending(`d-${a.id}`);
    try {
      await exec(disconnectAccountAction(a.id, a.version), t('disconnected'));
    } finally {
      setPending(null);
      setConfirming(null);
    }
  }

  return (
    <>
      {anyTest ? (
        <div className="banner warn mb" role="status" data-testid="test-mode-banner">
          {t('testBanner')} <a href="#capability-matrix">{t('testBannerLink')}</a>
        </div>
      ) : null}
      <h2 className="h3">{t('providers')}</h2>
      {manage ? (
        <div className="row wrap mb">
          <Select
            aria-label={t('connectBrand')}
            value={brandId}
            onChange={setChosenBrand}
            options={[
              { value: '', label: t('noBrand') },
              ...activeBrands.map((b) => ({ value: b.id, label: b.name })),
            ]}
          />
        </div>
      ) : null}
      <div className="grid g3" role="list" aria-label={t('providers')}>
        {providers.map((p) => (
          <Card key={p.provider} role="listitem" data-testid="provider-card">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h3 className="h3" style={{ margin: 0 }}>
                {labels.provider(p.provider)}
              </h3>
              {p.testMode ? <TestModeBadge /> : null}
            </div>
            <p className="muted">{p.available ? t('available') : t('unavailable')}</p>
            {manage ? (
              <Button
                size="sm"
                disabled={!p.available || pending !== null}
                aria-label={t('connectProvider', { provider: labels.provider(p.provider) })}
                onClick={() =>
                  void start(`c-${p.provider}`, connectAccountAction(p.provider, brandId || null))
                }
              >
                {t('connect')}
              </Button>
            ) : null}
          </Card>
        ))}
      </div>

      <h2 className="h3" style={{ marginTop: 24 }}>
        {t('connected')}
      </h2>
      {accounts.length === 0 ? (
        <EmptyState icon="megaphone" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <div className="grid g2" role="list" aria-label={t('connected')}>
          {accounts.map((a) => (
            <Card key={a.id} role="listitem" data-testid="account-card">
              <div className="row wrap" style={{ justifyContent: 'space-between' }}>
                <h3 className="h3" style={{ margin: 0 }}>
                  {a.displayName}
                </h3>
                <span className="row">
                  {a.testMode ? <TestModeBadge /> : null}
                  <Badge tone={a.status === 'connected' ? 'green' : 'amber'}>
                    {t(`status.${a.status}`)}
                  </Badge>
                </span>
              </div>
              <p className="muted">
                {labels.provider(a.provider)} · {labels.accountType(a.accountType)}
                {a.handle ? ' · ' : ''}
                {a.handle ? <bdi>{a.handle}</bdi> : null} · {brandName(a.brandId)}
              </p>
              {a.lastErrorCode ? <p className="muted">{t('lastErrorGeneric')}</p> : null}
              {a.capabilities ? (
                <ul
                  className="row wrap"
                  style={{ listStyle: 'none', padding: 0 }}
                  aria-label={t('capabilities')}
                >
                  {CAPABILITY_KEYS.map((k) => {
                    const state = a.capabilities?.capabilities[k] ?? 'unsupported';
                    return (
                      <li key={k} data-testid={`cap-${k}`} data-state={state}>
                        <Badge tone={capabilityTone(state)}>
                          {t('capabilityLabel', {
                            name: t(`capability.${k}`),
                            state: t(`capabilityState.${state}`),
                          })}
                        </Badge>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {manage && a.status !== 'disconnected' ? (
                <div className="row wrap" style={{ marginTop: 8 }}>
                  {a.status === 'connected' ? (
                    <Button
                      size="sm"
                      aria-label={t('checkFor', { name: a.displayName })}
                      disabled={pending !== null}
                      onClick={() => void check(a)}
                    >
                      {t('check')}
                    </Button>
                  ) : null}
                  {a.status === 'reauthorization_required' ? (
                    <Button
                      size="sm"
                      aria-label={t('reconnectFor', { name: a.displayName })}
                      disabled={pending !== null}
                      onClick={() => void start(`r-${a.id}`, reauthorizeAccountAction(a.id))}
                    >
                      {t('reconnect')}
                    </Button>
                  ) : null}
                  {confirming === a.id ? (
                    <>
                      <Button
                        size="sm"
                        variant="danger"
                        aria-label={t('confirmDisconnectFor', { name: a.displayName })}
                        loading={pending === `d-${a.id}`}
                        disabled={pending !== null}
                        onClick={() => void disconnect(a)}
                      >
                        {t('confirmDisconnect')}
                      </Button>
                      <Button
                        size="sm"
                        disabled={pending !== null}
                        onClick={() => setConfirming(null)}
                      >
                        {t('cancel')}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      aria-label={t('disconnectFor', { name: a.displayName })}
                      disabled={pending !== null}
                      onClick={() => setConfirming(a.id)}
                    >
                      {t('disconnect')}
                    </Button>
                  )}
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}

      <h2 className="h3" id="capability-matrix" style={{ marginTop: 24 }}>
        {t('matrix')}
      </h2>
      <p className="muted">{t('matrixSub')}</p>
      <div style={{ overflowX: 'auto' }} role="region" aria-label={t('matrix')} tabIndex={0}>
        <table className="table" data-testid="capability-matrix">
          <caption className="sr-only">{t('matrix')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('matrixAccount')}</th>
              {CAPABILITY_KEYS.map((k) => (
                <th key={k} scope="col">
                  {t(`capability.${k}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {providers.flatMap((p) =>
              p.accountTypes.map((at) => (
                <tr key={`${p.provider}-${at.accountType}`} data-testid={`matrix-${p.provider}`}>
                  <th scope="row">
                    {labels.provider(p.provider)} · {labels.accountType(at.accountType)}
                  </th>
                  {CAPABILITY_KEYS.map((k) => (
                    <td key={k} data-state={at.capabilities[k]}>
                      <Badge tone={capabilityTone(at.capabilities[k])}>
                        {t(`capabilityState.${at.capabilities[k]}`)}
                      </Badge>
                    </td>
                  ))}
                </tr>
              )),
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
