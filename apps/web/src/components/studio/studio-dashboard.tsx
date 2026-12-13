'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Badge, Card, Progress } from '@plan/ui';
import {
  countLabel,
  needsReconnect,
  POST_LIST_CAP,
  type Campaign,
  type JobLite,
  type PostLite,
} from '../../lib/api/studio';
import { useStudioLabels } from './use-labels';
import { useFormat } from '../../lib/use-format';

export type Section<T> = { ok: true; data: T } | { ok: false; reason: 'forbidden' | 'failed' };

interface Props {
  brands: Section<{ items: unknown[]; nextCursor: string | null }>;
  campaigns: Section<{ items: Campaign[]; nextCursor: string | null }>;
  posts: Section<PostLite[]>;
  scheduled: Section<{ items: JobLite[]; total: number }>;
  attention: Section<{ items: JobLite[]; total: number }>;
  nowIso: string;
}

/** The pipeline of the reference, in its order. */
const PIPELINE = [
  'draft',
  'in_production',
  'in_review',
  'changes_requested',
  'approved',
  'scheduled',
  'published',
  'failed',
] as const;

function Unavailable({ reason }: { reason: 'forbidden' | 'failed' }) {
  const t = useTranslations('studioHub.dashboard');
  return (
    <p className="muted" role="status" data-testid="section-unavailable">
      {reason === 'forbidden' ? t('forbidden') : t('failed')}
    </p>
  );
}

function Kpi({
  title,
  value,
  hint,
  href,
}: {
  title: string;
  value: string;
  hint?: string;
  href?: string;
}) {
  return (
    <Card>
      <h2 className="h3" style={{ margin: 0 }}>
        {href ? <Link href={href}>{title}</Link> : title}
      </h2>
      <p className="h1" style={{ margin: '8px 0' }}>
        {value}
      </p>
      {hint ? (
        <p className="muted" style={{ margin: 0 }}>
          {hint}
        </p>
      ) : null}
    </Card>
  );
}

export function StudioDashboard({ brands, campaigns, posts, scheduled, attention, nowIso }: Props) {
  const labels = useStudioLabels();
  const tj = useTranslations('studioHub.jobStatus');
  const t = useTranslations('studioHub.dashboard');
  const tc = useTranslations('studioAdmin.campaigns');
  const ts = useTranslations('studioHub.status');
  const f = useFormat();
  const now = Date.parse(nowIso);
  const postsMore = posts.ok && posts.data.length >= POST_LIST_CAP;
  const count = (s: string) => (posts.ok ? posts.data.filter((p) => p.status === s).length : 0);
  const titleOf = (postId: string): string =>
    (posts.ok ? posts.data.find((p) => p.id === postId)?.title : undefined) ?? t('untitledPost');
  const futureJobs = scheduled.ok
    ? scheduled.data.items
        .filter((j) => j.runAt && Date.parse(j.runAt) >= now)
        .sort((a, b) => Date.parse(a.runAt ?? '') - Date.parse(b.runAt ?? ''))
    : [];
  const upcoming = futureJobs.slice(0, 5);
  const weekCount = futureJobs.filter((j) => Date.parse(j.runAt ?? '') - now < 7 * 864e5).length;
  // the API returns the soonest jobs first: the week count is only a lower bound when the list was cut inside the week
  const lastRun = futureJobs.length
    ? Date.parse(futureJobs[futureJobs.length - 1]?.runAt ?? '')
    : 0;
  const scheduledMore =
    scheduled.ok && scheduled.data.total > scheduled.data.items.length && lastRun - now < 7 * 864e5;
  const activeCampaigns = campaigns.ok
    ? campaigns.data.items.filter((c) => c.status === 'active')
    : [];

  return (
    <>
      <div className="grid g4 mb">
        <div data-testid="kpi-brands">
          {brands.ok ? (
            <Kpi
              title={t('brands')}
              value={countLabel(brands.data.items.length, brands.data.nextCursor !== null)}
              href="/studio/brands"
            />
          ) : (
            <Card>
              <h2 className="h3">{t('brands')}</h2>
              <Unavailable reason={brands.reason} />
            </Card>
          )}
        </div>
        <div data-testid="kpi-campaigns">
          {campaigns.ok ? (
            <Kpi
              title={t('campaigns')}
              value={countLabel(campaigns.data.items.length, campaigns.data.nextCursor !== null)}
              hint={t('campaignsActive', { count: activeCampaigns.length })}
              href="/studio/campaigns"
            />
          ) : (
            <Card>
              <h2 className="h3">{t('campaigns')}</h2>
              <Unavailable reason={campaigns.reason} />
            </Card>
          )}
        </div>
        <div data-testid="kpi-review">
          {posts.ok ? (
            <Kpi
              title={t('inReview')}
              value={countLabel(count('in_review') + count('changes_requested'), postsMore)}
              hint={t('inReviewHint')}
              href="/studio/content?status=in_review"
            />
          ) : (
            <Card>
              <h2 className="h3">{t('inReview')}</h2>
              <Unavailable reason={posts.reason} />
            </Card>
          )}
        </div>
        <div data-testid="kpi-scheduled">
          {scheduled.ok ? (
            <Kpi
              title={t('scheduledWeek')}
              value={countLabel(weekCount, scheduledMore)}
              hint={t('scheduledWeekHint')}
              href="/studio/calendar"
            />
          ) : (
            <Card>
              <h2 className="h3">{t('scheduledWeek')}</h2>
              <Unavailable reason={scheduled.reason} />
            </Card>
          )}
        </div>
        <div data-testid="kpi-attention">
          {attention.ok ? (
            <Kpi
              title={t('needsAction')}
              value={String(attention.data.total)}
              hint={attention.data.total > 0 ? t('needsActionHint') : t('allClear')}
              href="/studio/queue?status=attention"
            />
          ) : (
            <Card>
              <h2 className="h3">{t('needsAction')}</h2>
              <Unavailable reason={attention.reason} />
            </Card>
          )}
        </div>
        <div data-testid="kpi-published">
          {posts.ok ? (
            <Kpi
              title={t('published')}
              value={countLabel(count('published'), postsMore)}
              href="/studio/analytics"
            />
          ) : (
            <Card>
              <h2 className="h3">{t('published')}</h2>
              <Unavailable reason={posts.reason} />
            </Card>
          )}
        </div>
      </div>

      <Card className="mb" data-testid="pipeline">
        <h2 className="h3">
          <Link href="/studio/content">{t('pipeline')}</Link>
        </h2>
        <p className="muted">{t('pipelineSub')}</p>
        {posts.ok ? (
          <ul className="row wrap" style={{ listStyle: 'none', padding: 0 }}>
            {PIPELINE.map((s) => (
              <li key={s} data-testid={`pipe-${s}`}>
                <Badge tone={s === 'failed' ? 'red' : s === 'published' ? 'green' : 'blue'}>
                  {ts(s)}: {f.num(count(s))}
                </Badge>
              </li>
            ))}
          </ul>
        ) : (
          <Unavailable reason={posts.reason} />
        )}
      </Card>

      <div className="grid g2 mb">
        <Card data-testid="upcoming">
          <h2 className="h3">
            <Link href="/studio/queue?status=scheduled">{t('upcoming')}</Link>
          </h2>
          {!scheduled.ok ? (
            <Unavailable reason={scheduled.reason} />
          ) : upcoming.length === 0 ? (
            <p className="muted">{t('upcomingEmpty')}</p>
          ) : (
            <ul className="col" style={{ listStyle: 'none', padding: 0 }}>
              {upcoming.map((j) => (
                <li key={j.id} className="row wrap" data-testid="upcoming-job">
                  <b>{titleOf(j.postId)}</b>
                  <span className="muted">{labels.provider(j.provider)}</span>
                  {j.testMode ? <Badge tone="amber">{t('testMode')}</Badge> : null}
                  <span className="muted">
                    {j.runAt ? `${f.dateLong(j.runAt)} ${f.time(j.runAt)}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card data-testid="failures">
          <h2 className="h3">
            <Link href="/studio/queue?status=attention">{t('failures')}</Link>
          </h2>
          <p className="muted">{t('failuresSub')}</p>
          {!attention.ok ? (
            <Unavailable reason={attention.reason} />
          ) : attention.data.items.length === 0 ? (
            <p className="muted" data-testid="failures-empty">
              {t('failuresEmpty')}
            </p>
          ) : (
            <ul className="col" style={{ listStyle: 'none', padding: 0 }}>
              {attention.data.items.map((j) => (
                <li key={j.id} data-testid="failure-row">
                  <div className="row wrap">
                    <b>{titleOf(j.postId)}</b>
                    <span className="muted">{labels.provider(j.provider)}</span>
                    <Badge tone={j.status === 'failed' ? 'red' : 'amber'}>{tj(j.status)}</Badge>
                  </div>
                  <p className="muted" style={{ margin: '4px 0' }}>
                    {j.lastErrorMessage ?? t('noDiagnostics')}
                  </p>
                  {needsReconnect(j) ? (
                    <Link href="/studio/accounts">{t('reconnectAccount')}</Link>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card data-testid="campaign-progress">
          <h2 className="h3">{t('campaignProgress')}</h2>
          {!campaigns.ok ? (
            <Unavailable reason={campaigns.reason} />
          ) : activeCampaigns.length === 0 ? (
            <p className="muted">{t('campaignProgressEmpty')}</p>
          ) : (
            <ul className="col" style={{ listStyle: 'none', padding: 0 }}>
              {activeCampaigns.slice(0, 5).map((c) => {
                const span = Date.parse(c.endDate) - Date.parse(c.startDate);
                const elapsed =
                  span > 0 ? Math.min(1, Math.max(0, (now - Date.parse(c.startDate)) / span)) : 1;
                return (
                  <li key={c.id}>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <Link href={`/studio/campaigns/${c.id}`}>{c.name}</Link>
                      <span className="muted">
                        {tc('brand')}: {c.brandName}
                      </span>
                    </div>
                    <Progress value={elapsed} label={t('timeElapsed', { name: c.name })} />
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
