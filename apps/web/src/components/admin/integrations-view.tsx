'use client';

import { useTranslations } from 'next-intl';
import { Badge, Card } from '@plan/ui';
import {
  destinationHost,
  STATE_TONE,
  type IntegrationStatus,
  type WebhookDestination,
  type WebhookHook,
} from '../../lib/api/admin';
import { capabilityTone, type ProviderInfo, type SocialAccount } from '../../lib/api/studio-social';
import type { OneOsStatus } from '../../lib/api/content-plan';
import { useFormat } from '../../lib/use-format';
import { OneOsCard } from './one-os-card';

/** What the page could read of the parts that live behind other permissions or features. */
export interface IntegrationsPageData {
  items: IntegrationStatus[];
  /** null = the viewer may not read it, or the feature is off. */
  hooks: WebhookHook[] | null;
  destinations: WebhookDestination[] | null;
  providers: ProviderInfo[] | null;
  accounts: SocialAccount[] | null;
  automationOn: boolean;
  /** null = this server has no One OS, or it could not be read. */
  oneOs: OneOsStatus | null;
}

function Details({ item }: { item: IntegrationStatus }) {
  const t = useTranslations('adminIntegrations');
  const rows = Object.entries(item.details).filter(([, v]) => v !== null && v !== '');
  if (rows.length === 0) return null;
  return (
    <dl className="kv" style={{ margin: 0 }}>
      {rows.map(([k, v]) => (
        <div key={k} className="row" style={{ gap: 8 }}>
          <dt className="muted">{t.has(`detail.${k}`) ? t(`detail.${k}`) : k}</dt>
          <dd style={{ margin: 0 }} {...(typeof v === 'boolean' ? {} : { dir: 'ltr' })}>
            {typeof v === 'boolean' ? (v ? t('yes') : t('no')) : String(v)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function IntegrationsView({ data }: { data: IntegrationsPageData }) {
  const t = useTranslations('adminIntegrations');
  const f = useFormat();
  return (
    <div className="col" style={{ gap: 16 }}>
      <p className="muted">{t('secretsNote')}</p>
      <div
        className="grid-auto"
        style={{
          display: 'grid',
          gap: 16,
          gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))',
        }}
      >
        {data.items.map((item) => (
          <Card
            key={item.id}
            title={t(`items.${item.id}`)}
            sub={t(`itemSub.${item.id}`)}
            actions={
              <Badge tone={STATE_TONE[item.state]} data-testid={`state-${item.id}`}>
                {t(`state.${item.state}`)}
              </Badge>
            }
            data-testid={`integration-${item.id}`}
          >
            <div className="col" style={{ gap: 8 }}>
              <div>
                <span className="muted">{t('owner')}: </span>
                {item.owner ? <strong>{item.owner}</strong> : <span>{t('noOwner')}</span>}
              </div>
              <Details item={item} />
              {item.state === 'test_mode' ? <p className="muted">{t('testModeNote')}</p> : null}
            </div>
          </Card>
        ))}
      </div>

      {data.oneOs ? <OneOsCard initial={data.oneOs} /> : null}

      <Card title={t('webhooks.title')} sub={t('webhooks.sub')} data-testid="webhooks">
        {!data.automationOn ? (
          <p className="muted">{t('webhooks.featureOff')}</p>
        ) : data.hooks === null || data.destinations === null ? (
          <p className="muted">{t('webhooks.noAccess')}</p>
        ) : (
          <div className="col" style={{ gap: 12 }}>
            <h3 className="h3">{t('webhooks.inbound')}</h3>
            {data.hooks.length === 0 ? (
              <p className="muted">{t('webhooks.noHooks')}</p>
            ) : (
              <ul className="col" style={{ gap: 6, listStyle: 'none', padding: 0, margin: 0 }}>
                {data.hooks.map((h) => (
                  <li key={h.id} className="row wrap" style={{ gap: 8 }}>
                    <strong>{h.name}</strong>
                    <Badge tone={h.enabled ? 'green' : 'gray'}>
                      {h.enabled ? t('webhooks.enabled') : t('webhooks.disabled')}
                    </Badge>
                    <span className="muted">
                      {h.rotatedAt
                        ? t('webhooks.rotated', { date: f.date(h.rotatedAt) })
                        : t('webhooks.neverRotated')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <h3 className="h3">{t('webhooks.outbound')}</h3>
            {data.destinations.length === 0 ? (
              <p className="muted">{t('webhooks.noDestinations')}</p>
            ) : (
              <ul className="col" style={{ gap: 6, listStyle: 'none', padding: 0, margin: 0 }}>
                {data.destinations.map((d) => (
                  <li key={d.id} className="row wrap" style={{ gap: 8 }}>
                    <strong>{d.name}</strong>
                    <span className="muted" dir="ltr">
                      {destinationHost(d.url)}
                    </span>
                    <Badge tone={d.enabled ? 'green' : 'gray'}>
                      {d.enabled ? t('webhooks.enabled') : t('webhooks.disabled')}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Card>

      <Card title={t('social.title')} sub={t('social.sub')} data-testid="social">
        {data.providers === null ? (
          <p className="muted">{t('social.noAccess')}</p>
        ) : (
          <div className="col" style={{ gap: 12 }}>
            <p className="muted">
              {data.accounts === null
                ? t('social.accountsUnavailable')
                : t('social.accounts', { count: data.accounts.length })}
            </p>
            <div
              style={{ overflowX: 'auto' }}
              tabIndex={0}
              role="region"
              aria-label={t('social.caption')}
            >
              <table className="table" data-testid="capability-matrix">
                <caption className="sr-only">{t('social.caption')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('social.provider')}</th>
                    <th scope="col">{t('social.availability')}</th>
                    <th scope="col">{t('social.capabilities')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.providers.map((p) => {
                    const states = p.accountTypes.flatMap((a) => Object.values(a.capabilities));
                    const count = (x: string) => states.filter((v) => v === x).length;
                    const worst =
                      count('verified') === 0
                        ? count('not_verified') > 0
                          ? 'not_verified'
                          : 'unsupported'
                        : count('not_verified') === 0 && count('unsupported') === 0
                          ? 'verified'
                          : 'partial';
                    return (
                      <tr key={p.provider} data-provider={p.provider}>
                        <th scope="row">{p.provider}</th>
                        <td>
                          <Badge tone={p.testMode ? 'amber' : p.available ? 'blue' : 'gray'}>
                            {p.testMode
                              ? t('state.test_mode')
                              : p.available
                                ? t('state.configured')
                                : t('state.not_configured')}
                          </Badge>
                        </td>
                        <td>
                          <Badge tone={worst === 'partial' ? 'amber' : capabilityTone(worst)}>
                            {t(`capability.${worst}`)}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
