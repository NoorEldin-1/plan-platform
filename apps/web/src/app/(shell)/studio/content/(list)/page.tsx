import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { OrgApiError } from '../../../../../lib/api/org';
import { getContentApi } from '../../../../../lib/api/content.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { ContentListView } from '../../../../../components/studio-content/content-list-view';
import { PAGE_SIZE } from '../../../../../components/studio-content/content-logic';
import { CONTENT_STATUSES, type ContentStatus } from '../../../../../lib/api/content';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioContent.list');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: string): string => (UUID.test(v) ? v : '');

export default async function ContentPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('studioContent.list'),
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
  const brandId = id(one(sp.brandId));
  const campaignId = id(one(sp.campaignId));
  const rawStatus = one(sp.status);
  const status = (CONTENT_STATUSES as readonly string[]).includes(rawStatus)
    ? (rawStatus as ContentStatus)
    : 'all';
  const q = one(sp.q).slice(0, 120);
  const page = Math.max(1, Number.parseInt(one(sp.page), 10) || 1);
  try {
    const api = await getContentApi();
    const [posts, brands, campaigns] = await Promise.all([
      api.listPosts({
        status,
        page,
        pageSize: PAGE_SIZE,
        ...(brandId ? { brandId } : {}),
        ...(campaignId ? { campaignId } : {}),
        ...(q ? { q } : {}),
      }),
      api.listBrands(),
      api.listCampaigns(),
    ]);
    return (
      <>
        {head}
        <ContentListView
          posts={posts.items}
          total={posts.total}
          brands={brands}
          campaigns={campaigns}
          filters={{ brandId, campaignId, status, q, page }}
        />
      </>
    );
  } catch (e) {
    if (e instanceof OrgApiError && e.status === 401) redirect('/login');
    return (
      <>
        {head}
        {e instanceof OrgApiError && e.status === 403 ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
}
