import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { OrgApiError } from '../../../../lib/api/org';
import { getContentApi } from '../../../../lib/api/content.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { PAGE_SIZE } from '../../../../components/studio-content/content-logic';
import { MediaView } from '../../../../components/studio-content/media-view';
import type { MediaKind } from '../../../../lib/api/content';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioContent.media');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ['image', 'video', 'document'];

export default async function MediaPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('studioContent.media'),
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
  const kind = KINDS.includes(one(sp.kind)) ? (one(sp.kind) as MediaKind) : '';
  const archived = one(sp.archived) === '1';
  const page = Math.max(1, Number.parseInt(one(sp.page), 10) || 1);
  try {
    const api = await getContentApi();
    const [assets, brands] = await Promise.all([
      api.listAssets({
        status: archived ? 'archived' : 'active',
        page,
        pageSize: PAGE_SIZE,
        ...(brandId ? { brandId } : {}),
        ...(kind ? { kind } : {}),
      }),
      api.listBrands(),
    ]);
    return (
      <>
        {head}
        <MediaView
          assets={assets.items}
          total={assets.total}
          page={page}
          brands={brands}
          brandId={brandId}
          kind={kind}
          showArchived={archived}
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
