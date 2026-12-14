import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BrandsView } from '../../../../../components/studio/brands-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { OrgApiError } from '../../../../../lib/api/org';
import { Pager } from '../../../../../components/studio/pager';
import { getStudioApi } from '../../../../../lib/api/studio.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioAdmin.brands');
  return { title: t('title') };
}

const PAGE_SIZE = 12;

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');

export default async function BrandsPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('studioAdmin.brands'),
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
  const q = one(sp.q).slice(0, 120);
  const status = one(sp.status) === 'archived' ? 'archived' : 'active';
  try {
    const api = await getStudioApi();
    const cursor = one(sp.cursor).slice(0, 500) || undefined;
    const data = await api.listBrands({
      status,
      limit: PAGE_SIZE,
      ...(q ? { q } : {}),
      ...(cursor ? { cursor } : {}),
    });
    const hrefFor = (c: string | null) => {
      const p = new URLSearchParams({ ...(q ? { q } : {}), status, ...(c ? { cursor: c } : {}) });
      return `/studio/brands?${p}`;
    };
    return (
      <>
        {head}
        <BrandsView brands={data.items} q={q} status={status} />
        <Pager cursor={cursor} nextCursor={data.nextCursor} hrefFor={hrefFor} />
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
