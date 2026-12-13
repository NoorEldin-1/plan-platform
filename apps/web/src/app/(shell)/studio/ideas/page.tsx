import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { OrgApiError } from '../../../../lib/api/org';
import { getContentApi } from '../../../../lib/api/content.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { IdeasView } from '../../../../components/studio-content/ideas-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioContent.ideas');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function IdeasPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('studioContent.ideas'),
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
  const brandId = UUID.test(one(sp.brandId)) ? one(sp.brandId) : '';
  try {
    const api = await getContentApi();
    const [ideas, brands, campaigns] = await Promise.all([
      api.listIdeas({ status: 'all', ...(brandId ? { brandId } : {}) }),
      api.listBrands(),
      api.listCampaigns(),
    ]);
    return (
      <>
        {head}
        <IdeasView ideas={ideas} brands={brands} campaigns={campaigns} brandId={brandId} />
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
