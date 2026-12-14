import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import '../../../../components/studio/publishing.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { StudioCompetitorsView } from '../../../../components/studio/studio-competitors-view';
import { OrgApiError } from '../../../../lib/api/org';
import { getStudioCompetitorsApi } from '../../../../lib/api/studio-competitors.server';
import { getStudioApi } from '../../../../lib/api/studio.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioCompetitors');
  return { title: t('title') };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function CompetitorsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [t, session, sp] = await Promise.all([
    getTranslations('studioCompetitors'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'social.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const raw = Array.isArray(sp.brand) ? (sp.brand[0] ?? '') : (sp.brand ?? '');
  const brandId = UUID.test(raw) ? raw.toLowerCase() : '';
  const rawTrend = Array.isArray(sp.competitor) ? (sp.competitor[0] ?? '') : (sp.competitor ?? '');
  const trendId = UUID.test(rawTrend) ? rawTrend.toLowerCase() : '';
  try {
    const [api, studio] = await Promise.all([getStudioCompetitorsApi(), getStudioApi()]);
    const [competitors, providers, brands, trend] = await Promise.all([
      api.list({ ...(brandId ? { brandId } : {}), status: 'active' }),
      api.providers(),
      studio.listBrands({ status: 'active' }).catch(() => ({ items: [] })),
      // an unknown or hidden competitor just shows no trend
      trendId ? api.get(trendId).catch(() => null) : Promise.resolve(null),
    ]);
    return (
      <>
        {head}
        <StudioCompetitorsView
          competitors={competitors}
          providers={providers}
          brands={brands.items.map((b) => ({ id: b.id, name: b.name }))}
          brandId={brandId}
          trend={trend}
        />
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
