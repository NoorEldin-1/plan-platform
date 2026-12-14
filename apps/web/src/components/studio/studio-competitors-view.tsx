'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Badge, Button, Card, EmptyState, Field, Input, useToast } from '@plan/ui';
import { Select } from '../controls';
import {
  archiveCompetitorAction,
  followCompetitorAction,
} from '../../app/(shell)/studio/competitors/actions';
import {
  checkReason,
  followerChange,
  type Competitor,
  type CompetitorDetail,
  type CompetitorProvider,
} from '../../lib/api/studio-competitors';
import { Chart } from '../charts/chart';
import { usePermissions } from '../../lib/session-context';
import { useStudioLabels } from './use-labels';

export interface CompetitorBrand {
  id: string;
  name: string;
}

const HANDLE = /^@?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * Competitor tracking (`/studio/competitors`): the public accounts a brand follows, with the latest public figures
 * and the change since the reading before. Providers that offer no API for it are listed with the reason, never
 * hidden; nothing here posts to or contacts the followed account.
 */
export function StudioCompetitorsView({
  competitors,
  providers,
  brands,
  brandId,
  trend,
}: {
  competitors: Competitor[];
  providers: CompetitorProvider[];
  brands: CompetitorBrand[];
  brandId: string;
  /** The competitor whose follower history is drawn (chosen with the "Trend" button). */
  trend?: CompetitorDetail | null;
}) {
  const t = useTranslations('studioCompetitors');
  const format = useFormatter();
  const router = useRouter();
  const toast = useToast();
  const labels = useStudioLabels();
  const { can } = usePermissions();
  const canManage = can('social.manage_brand');
  const [busy, setBusy] = useState(false);
  const firstTrackable = providers.find((p) => p.trackable)?.provider ?? '';
  const [provider, setProvider] = useState(firstTrackable);
  const [handle, setHandle] = useState('');
  const [formBrand, setFormBrand] = useState(brandId || brands[0]?.id || '');
  const [error, setError] = useState<string | null>(null);
  const brandName = new Map(brands.map((b) => [b.id, b.name]));

  const query = (next: { brand?: string; trend?: string }) => {
    const sp = new URLSearchParams();
    const b = next.brand ?? brandId;
    if (b) sp.set('brand', b);
    if (next.trend) sp.set('competitor', next.trend);
    const q = sp.toString();
    router.replace(q ? `?${q}` : '?');
  };
  const filterBrand = (id: string) => query({ brand: id });
  // oldest first, and only readings that have a follower figure
  const points = (trend?.history ?? [])
    .filter((h) => typeof h.followers === 'number')
    .slice()
    .reverse();

  const follow = async () => {
    setError(null);
    if (!HANDLE.test(handle.trim())) {
      setError(t('handleInvalid'));
      return;
    }
    setBusy(true);
    const res = await followCompetitorAction({
      brandId: formBrand,
      provider,
      handle: handle.trim(),
    });
    setBusy(false);
    if (!res.ok) {
      const code = res.error.code;
      setError(
        code === 'COMPETITOR_ALREADY_TRACKED'
          ? t('duplicate')
          : code === 'COMPETITOR_PROVIDER_UNSUPPORTED'
            ? t('providerUnsupported')
            : t('followFailed'),
      );
      return;
    }
    setHandle('');
    toast(t('followed'), { tone: 'green', icon: 'check' });
    router.refresh();
  };

  const stop = async (c: Competitor) => {
    setBusy(true);
    const res = await archiveCompetitorAction(c.id, c.version);
    setBusy(false);
    if (!res.ok) {
      toast(res.error.code === 'STALE_VERSION' ? t('stale') : t('archiveFailed'), {
        tone: 'red',
        icon: 'alert',
      });
    }
    router.refresh();
  };

  const num = (n: number | null | undefined) => (typeof n === 'number' ? format.number(n) : '—');
  const when = (iso: string | null) =>
    iso ? format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' }) : t('never');

  return (
    <section aria-label={t('title')} data-testid="competitors">
      <div className="row wrap mb">
        <Select
          aria-label={t('brandFilter')}
          value={brandId || 'all'}
          onChange={(v) => filterBrand(v === 'all' ? '' : v)}
          options={[
            { value: 'all', label: t('allBrands') },
            ...brands.map((b) => ({ value: b.id, label: b.name })),
          ]}
        />
      </div>

      {canManage && brands.length > 0 ? (
        <Card data-testid="competitor-form">
          <h2 className="h3">{t('follow')}</h2>
          <div className="row wrap">
            <Field label={t('brand')}>
              <Select
                value={formBrand}
                onChange={setFormBrand}
                options={brands.map((b) => ({ value: b.id, label: b.name }))}
              />
            </Field>
            <Field label={t('provider')}>
              <Select
                value={provider}
                onChange={setProvider}
                options={providers.map((p) => ({
                  value: p.provider,
                  label: p.trackable
                    ? labels.provider(p.provider)
                    : `${labels.provider(p.provider)} — ${t(`reason.${p.reason ?? 'no_public_api'}`)}`,
                  disabled: !p.trackable,
                }))}
              />
            </Field>
            <Field label={t('handle')} hint={t('handleHint')} {...(error ? { error } : {})}>
              <Input
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                maxLength={65}
                autoComplete="off"
              />
            </Field>
            <Button
              disabled={busy || !provider || !formBrand || handle.trim() === ''}
              onClick={follow}
            >
              {t('followAction')}
            </Button>
          </div>
        </Card>
      ) : null}

      {competitors.length === 0 ? (
        <EmptyState icon="users" title={t('zero')} description={t('zeroText')} />
      ) : (
        <Card>
          <table className="table" data-testid="competitor-table">
            <caption className="sr-only">{t('title')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('col.account')}</th>
                <th scope="col">{t('col.brand')}</th>
                <th scope="col">{t('col.followers')}</th>
                <th scope="col">{t('col.change')}</th>
                <th scope="col">{t('col.posts')}</th>
                <th scope="col">{t('col.engagement')}</th>
                <th scope="col">{t('col.checked')}</th>
                <th scope="col">{t('col.status')}</th>
                {canManage ? (
                  <th scope="col">
                    <span className="sr-only">{t('col.actions')}</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {competitors.map((c) => {
                const delta = followerChange(c);
                const reason = checkReason(c);
                return (
                  <tr key={c.id} data-testid="competitor-row" data-status={c.lastStatus}>
                    <th scope="row">
                      <strong>{c.displayName || `@${c.handle}`}</strong>
                      <div className="muted">
                        {labels.provider(c.provider)} · @{c.handle}
                      </div>
                    </th>
                    <td>{brandName.get(c.brandId) ?? '—'}</td>
                    <td data-testid="competitor-followers">{num(c.latest?.followers)}</td>
                    <td data-testid="competitor-change">
                      {delta === null ? (
                        '—'
                      ) : (
                        <Badge tone={delta > 0 ? 'green' : delta < 0 ? 'red' : 'gray'}>
                          {delta > 0 ? '+' : ''}
                          {format.number(delta)}
                        </Badge>
                      )}
                    </td>
                    <td>{num(c.latest?.mediaCount)}</td>
                    <td>
                      {c.latest?.avgLikes === null || c.latest === null
                        ? '—'
                        : t('engagement', {
                            likes: format.number(c.latest.avgLikes ?? 0),
                            comments: format.number(c.latest.avgComments ?? 0),
                          })}
                    </td>
                    <td>{when(c.lastCheckedAt)}</td>
                    <td>
                      <Badge
                        tone={reason === 'ok' ? 'green' : reason === 'pending' ? 'gray' : 'amber'}
                      >
                        {t(`status.${reason}`)}
                      </Badge>
                    </td>
                    {canManage ? (
                      <td>
                        <div className="row">
                          <Button
                            size="sm"
                            aria-pressed={trend?.id === c.id}
                            onClick={() => query({ trend: trend?.id === c.id ? '' : c.id })}
                          >
                            {t('trend')}
                          </Button>
                          <Button size="sm" disabled={busy} onClick={() => stop(c)}>
                            {t('stop')}
                          </Button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      {trend ? (
        <Card data-testid="competitor-trend">
          <h2 className="h3">
            {t('trendTitle', { name: trend.displayName || `@${trend.handle}` })}
          </h2>
          {points.length < 2 ? (
            <p className="muted">{t('trendNeedsMore')}</p>
          ) : (
            <Chart
              testId="competitor-trend-chart"
              label={t('trendLabel', {
                name: trend.displayName || `@${trend.handle}`,
                count: points.length,
              })}
              legend={false}
              spec={{
                kind: 'line',
                labels: points.map((p) =>
                  format.dateTime(new Date(p.collectedAt), { dateStyle: 'medium' }),
                ),
                series: [{ name: t('col.followers'), values: points.map((p) => p.followers) }],
              }}
              table={{
                head: [t('trendDate'), t('col.followers')],
                rows: points.map((p) => [
                  format.dateTime(new Date(p.collectedAt), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                  num(p.followers),
                ]),
              }}
            />
          )}
        </Card>
      ) : null}
      <p className="hint">{t('note')}</p>
    </section>
  );
}
