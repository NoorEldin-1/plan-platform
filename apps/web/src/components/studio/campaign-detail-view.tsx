'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Badge, Card } from '@plan/ui';
import type { Campaign } from '../../lib/api/studio';
import { PageHead } from '../organization/page-state';

export function CampaignDetailView({
  campaign,
  brandArchived,
}: {
  campaign: Campaign;
  brandArchived: boolean;
}) {
  const t = useTranslations('studioHub.campaign');
  const tc = useTranslations('studioAdmin.campaigns');
  return (
    <>
      <PageHead
        title={campaign.name}
        sub={campaign.objective ?? t('sub')}
        actions={<Badge tone="blue">{tc(`status.${campaign.status}`)}</Badge>}
      />
      <p>
        <Link href="/studio/campaigns">{t('back')}</Link>
      </p>
      {brandArchived ? (
        <div className="banner warn" role="status" data-testid="campaign-brand-archived">
          {t('brandArchived')}
        </div>
      ) : null}
      <Card data-testid="campaign-detail">
        <dl className="col">
          <div>
            <dt className="muted">{tc('brand')}</dt>
            <dd>
              <Link href={`/studio/brands/${campaign.brandId}`}>{campaign.brandName}</Link>
            </dd>
          </div>
          <div>
            <dt className="muted">{t('dates')}</dt>
            <dd>
              {campaign.startDate} – {campaign.endDate}
            </dd>
          </div>
          <div>
            <dt className="muted">{t('owner')}</dt>
            <dd>{campaign.owner.displayName}</dd>
          </div>
          {campaign.budget ? (
            <div>
              <dt className="muted">{tc('budget')}</dt>
              <dd>
                {campaign.budget} {campaign.currency}
              </dd>
            </div>
          ) : null}
          {campaign.channels.length > 0 ? (
            <div>
              <dt className="muted">{tc('channels')}</dt>
              <dd>{campaign.channels.map((c) => tc(`channel.${c}`)).join(', ')}</dd>
            </div>
          ) : null}
          {campaign.kpis.length > 0 ? (
            <div>
              <dt className="muted">{tc('kpis')}</dt>
              <dd>{campaign.kpis.map((k) => k.name).join(', ')}</dd>
            </div>
          ) : null}
        </dl>
      </Card>
    </>
  );
}
