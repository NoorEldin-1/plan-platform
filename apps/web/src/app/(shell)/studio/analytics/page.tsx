import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import '../../../../components/studio/publishing.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { PublishingNav } from '../../../../components/studio/publishing-nav';
import { getStudioApi } from '../../../../lib/api/studio.server';
import { StudioAnalyticsView } from '../../../../components/studio/studio-analytics-view';
import { OrgApiError } from '../../../../lib/api/org';
import { ANALYTICS_GROUPS, type AnalyticsGroup } from '../../../../lib/api/publishing';
import { getPublishingApi } from '../../../../lib/api/publishing.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioPublishing.analytics');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 25;

export default async function AnalyticsPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('studioPublishing.analytics'),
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
  const g = one(sp.groupBy);
  const groupBy: AnalyticsGroup = (ANALYTICS_GROUPS as readonly string[]).includes(g)
    ? (g as AnalyticsGroup)
    : 'content';
  const brandId = UUID.test(one(sp.brand)) ? one(sp.brand).toLowerCase() : '';
  const rawOffset = Number.parseInt(one(sp.offset), 10);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.min(rawOffset, 100_000) : 0;
  try {
    const [api, studio] = await Promise.all([getPublishingApi(), getStudioApi()]);
    const [accounts, brands] = await Promise.all([
      api.listAccounts(),
      studio.listBrands({ status: 'active' }).catch(() => ({ items: [] })),
    ]);
    const providers = [...new Set(accounts.items.map((a) => a.provider))].sort();
    // only a platform the organization actually has is passed on (anything else is ignored, not an error)
    const provider = providers.includes(one(sp.provider)) ? one(sp.provider) : '';
    const result = await api.analytics({
      groupBy,
      ...(brandId ? { brandId } : {}),
      ...(provider ? { provider } : {}),
      limit: PAGE,
      offset,
    });
    return (
      <>
        {head}
        <PublishingNav />
        <StudioAnalyticsView
          result={result}
          accounts={accounts.items}
          options={{
            brands: brands.items.map((b) => ({ id: b.id, name: b.name })),
            providers,
          }}
          brandId={brandId}
          provider={provider}
          offset={offset}
          limit={PAGE}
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
