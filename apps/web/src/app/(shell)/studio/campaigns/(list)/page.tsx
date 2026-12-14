import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CampaignsView } from '../../../../../components/studio/campaigns-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { OrgApiError } from '../../../../../lib/api/org';
import { CAMPAIGN_STATUSES, type CampaignStatus } from '../../../../../lib/api/studio';
import { Pager } from '../../../../../components/studio/pager';
import { getStudioApi } from '../../../../../lib/api/studio.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioAdmin.campaigns');
  return { title: t('title') };
}

const PAGE_SIZE = 12;

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');

export default async function CampaignsPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('studioAdmin.campaigns'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'studio.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const q = one(sp.q).slice(0, 200);
  const raw = one(sp.status);
  const status: CampaignStatus | 'all' = (CAMPAIGN_STATUSES as readonly string[]).includes(raw)
    ? (raw as CampaignStatus)
    : 'all';
  const cursor = one(sp.cursor).slice(0, 500) || undefined;
  try {
    const api = await getStudioApi();
    const [campaigns, brands, archived] = await Promise.all([
      api.listCampaigns({
        status,
        limit: PAGE_SIZE,
        ...(q ? { q } : {}),
        ...(cursor ? { cursor } : {}),
      }),
      api.listBrands({ status: 'active', limit: 100 }),
      api.listBrands({ status: 'archived', limit: 100 }),
    ]);
    const hrefFor = (c: string | null) => {
      const p = new URLSearchParams({
        ...(q ? { q } : {}),
        ...(status !== 'all' ? { status } : {}),
        ...(c ? { cursor: c } : {}),
      });
      return `/studio/campaigns?${p}`;
    };
    return (
      <>
        {head}
        <CampaignsView
          campaigns={campaigns.items}
          brands={brands.items.map((b) => ({ id: b.id, name: b.name }))}
          archivedBrandIds={archived.items.map((b) => b.id)}
          q={q}
          status={status}
        />
        <Pager cursor={cursor} nextCursor={campaigns.nextCursor} hrefFor={hrefFor} />
      </>
    );
  } catch (e) {
    return (
      <>
        {head}
        {e instanceof OrgApiError && e.status === 403 ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
}
