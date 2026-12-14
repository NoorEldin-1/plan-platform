'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { Badge, Button, Card, EmptyState, Segmented } from '@plan/ui';
import {
  ANALYTICS_GROUPS,
  type AnalyticsGroup,
  type AnalyticsResult,
  type StudioAccount,
} from '../../lib/api/publishing';
import { Chart } from '../charts/chart';
import { Select } from '../controls';

const TONE = { verified: 'green', not_verified: 'amber', unsupported: 'gray' } as const;

export interface AnalyticsFilterOptions {
  brands: { id: string; name: string }[];
  providers: string[];
}

export function StudioAnalyticsView({
  result,
  accounts,
  options,
  brandId,
  provider,
  offset,
  limit,
}: {
  result: AnalyticsResult;
  accounts: StudioAccount[];
  options: AnalyticsFilterOptions;
  brandId: string;
  provider: string;
  offset: number;
  limit: number;
}) {
  const t = useTranslations('studioPublishing.analytics');
  const tc = useTranslations('studioPublishing.common');
  const format = useFormatter();
  const router = useRouter();
  const pathname = usePathname();
  const groupBy: AnalyticsGroup = result.groupBy;
  const byId = new Map(accounts.map((a) => [a.id, a]));

  const go = (next: {
    groupBy?: AnalyticsGroup;
    brand?: string;
    provider?: string;
    offset?: number;
  }) => {
    const sp = new URLSearchParams();
    sp.set('groupBy', next.groupBy ?? groupBy);
    const b = next.brand ?? brandId;
    const p = next.provider ?? provider;
    if (b) sp.set('brand', b);
    if (p) sp.set('provider', p);
    if (next.offset) sp.set('offset', String(next.offset));
    router.replace(`${pathname}?${sp}`);
  };

  const when = (iso: string | null) =>
    iso ? format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' }) : t('never');
  const labelOf = (key: string, label: string | null) =>
    key === '' && groupBy === 'campaign' ? t('noCampaign') : (label ?? t('unnamed'));
  const showMetrics = (v: Record<string, number>) =>
    Object.keys(v).length > 0 ? (
      <ul style={{ margin: 0, paddingInlineStart: 0, listStyle: 'none' }}>
        {Object.entries(v).map(([k, n]) => (
          <li key={k}>
            {k}: <strong>{format.number(n)}</strong>
          </li>
        ))}
      </ul>
    ) : (
      <span className="muted">{t('noReadings')}</span>
    );

  // the chart reads the first rows only (a bar chart of dozens of groups says nothing); the table below has all of them
  const chartRows = result.items.filter((r) => r.published + r.failed > 0).slice(0, 8);
  const ranked = result.items
    .filter((r) => r.published > 0)
    .map((r) => ({ name: labelOf(r.key, r.label), value: r.published }))
    .sort((a, b) => b.value - a.value);
  // at most five parts: the largest four and the rest together
  const share =
    ranked.length > 5
      ? [
          ...ranked.slice(0, 4),
          { name: t('other'), value: ranked.slice(4).reduce((n, p) => n + p.value, 0) },
        ]
      : ranked;
  const shareTotal = share.reduce((n, p) => n + p.value, 0);

  const total = result.total;
  const from = total === 0 ? 0 : offset + 1;
  const to = Math.min(offset + limit, total);
  const anyTest = accounts.some((a) => a.testMode);

  return (
    <>
      {anyTest ? (
        <div className="sp-banner" role="note">
          <Badge tone="amber">{tc('testMode')}</Badge> {tc('testModeBanner')}
        </div>
      ) : null}
      <p className="muted">{t('metricValues')}</p>

      <div className="row wrap mb">
        <Segmented
          aria-label={t('groupLabel')}
          value={groupBy}
          onChange={(v) => go({ groupBy: v as AnalyticsGroup, offset: 0 })}
          items={ANALYTICS_GROUPS.map((g) => ({ value: g, label: t(`group.${g}`) }))}
        />
        <Select
          aria-label={tc('brandFilter')}
          value={brandId || 'all'}
          onChange={(v) => go({ brand: v === 'all' ? '' : v, offset: 0 })}
          options={[
            { value: 'all', label: tc('allBrands') },
            ...options.brands.map((b) => ({ value: b.id, label: b.name })),
          ]}
        />
        <Select
          aria-label={t('platformFilter')}
          value={provider || 'all'}
          onChange={(v) => go({ provider: v === 'all' ? '' : v, offset: 0 })}
          options={[
            { value: 'all', label: t('allPlatforms') },
            ...options.providers.map((p) => ({ value: p, label: p })),
          ]}
        />
      </div>

      {chartRows.length > 0 ? (
        <Card>
          <div className="card-head">
            <div>
              <h2 className="h3">{t('chartTitle')}</h2>
              <div className="sub">{t('chartSub')}</div>
            </div>
          </div>
          <div className="grid g2">
            <Chart
              testId="analytics-chart"
              label={t('chartLabel', {
                group: t(`column.${groupBy}`).toLowerCase(),
                count: chartRows.length,
              })}
              spec={{
                kind: 'bar',
                labels: chartRows.map((r) => labelOf(r.key, r.label)),
                series: [
                  { name: t('published'), values: chartRows.map((r) => r.published) },
                  { name: t('failed'), values: chartRows.map((r) => r.failed) },
                ],
              }}
              table={{
                head: [t(`column.${groupBy}`), t('published'), t('failed')],
                rows: chartRows.map((r) => [
                  labelOf(r.key, r.label),
                  format.number(r.published),
                  format.number(r.failed),
                ]),
              }}
            />
            {share.length > 1 ? (
              <Chart
                testId="analytics-share"
                label={t('shareLabel', { group: t(`column.${groupBy}`).toLowerCase() })}
                height={200}
                spec={{
                  kind: 'donut',
                  parts: share,
                  center: { value: format.number(shareTotal), label: t('published') },
                }}
                table={{
                  head: [t(`column.${groupBy}`), t('published')],
                  rows: share.map((p) => [p.name, format.number(p.value)]),
                }}
              />
            ) : null}
          </div>
        </Card>
      ) : null}

      <Card>
        <h2 className="h3">{t(`by.${groupBy}`)}</h2>
        {result.items.length === 0 ? (
          <EmptyState icon="chart" title={t('empty')} description={t('emptyText')} />
        ) : (
          <div className="table-wrap" role="region" aria-label={t('tableLabel')} tabIndex={0}>
            <table className="table" aria-label={t('tableLabel')} data-testid="analytics-table">
              <thead>
                <tr>
                  <th scope="col">{t(`column.${groupBy}`)}</th>
                  <th scope="col">{t('published')}</th>
                  <th scope="col">{t('failed')}</th>
                  <th scope="col">{t('lastPublished')}</th>
                  <th scope="col">{t('metrics')}</th>
                </tr>
              </thead>
              <tbody>
                {result.items.map((r) => {
                  const a = groupBy === 'account' ? byId.get(r.key) : undefined;
                  const state = a?.capabilities?.capabilities.analytics ?? 'not_verified';
                  return (
                    <tr key={r.key} data-testid="analytics-row">
                      <td className="sp-cell">
                        {labelOf(r.key, r.label)}{' '}
                        {a?.testMode ? <Badge tone="amber">{tc('testMode')}</Badge> : null}
                      </td>
                      <td>{format.number(r.published)}</td>
                      <td>{format.number(r.failed)}</td>
                      <td>{when(r.lastPublishedAt)}</td>
                      <td>
                        {groupBy === 'account' ? (
                          <>
                            <Badge tone={TONE[state]}>
                              {state === 'verified'
                                ? t('metricsVerified')
                                : state === 'unsupported'
                                  ? t('metricsUnsupported')
                                  : t('metricsNotVerified')}
                            </Badge>
                            {state === 'not_verified' ? (
                              <div className="muted">{t('metricsNotVerifiedText')}</div>
                            ) : null}
                            {state === 'unsupported' ? (
                              <div className="muted">{t('metricsUnsupportedText')}</div>
                            ) : null}
                          </>
                        ) : null}
                        {showMetrics(r.metrics)}
                        {r.metricsLinkPending > 0 ? (
                          <>
                            <Badge tone="amber">
                              {t('linkPending')} ({r.metricsLinkPending})
                            </Badge>
                            <div className="muted">{t('linkPendingText')}</div>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {total > 0 ? (
          <div className="row wrap mt" style={{ justifyContent: 'space-between' }}>
            <span className="muted">{t('shown', { from, to, total })}</span>
            <div className="row">
              <Button
                disabled={offset === 0}
                onClick={() => go({ offset: Math.max(0, offset - limit) })}
              >
                {t('prevPage')}
              </Button>
              <Button
                disabled={offset + limit >= total}
                onClick={() => go({ offset: offset + limit })}
              >
                {t('nextPage')}
              </Button>
            </div>
          </div>
        ) : null}
      </Card>
    </>
  );
}
