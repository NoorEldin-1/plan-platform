import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { BrandDetailView } from '../../../../../components/studio/brand-detail-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { OrgApiError } from '../../../../../lib/api/org';
import type { BrandDetail, StudioApi } from '../../../../../lib/api/studio';
import {
  getAssignableMembers,
  getStudioApi,
  getStudioSocialApi,
} from '../../../../../lib/api/studio.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioHub.brand');
  return { title: t('title') };
}

export default async function BrandPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, session, { id }] = await Promise.all([
    getTranslations('studioHub.brand'),
    getSession(),
    params,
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
  let brand: BrandDetail;
  let api: StudioApi;
  try {
    api = await getStudioApi();
    brand = await api.getBrand(id);
  } catch (e) {
    return (
      <>
        {head}
        {e instanceof OrgApiError && (e.status === 403 || e.status === 404) ? (
          <NoAccess />
        ) : (
          <LoadFailed />
        )}
      </>
    );
  }
  // The brand itself is loaded; each side list degrades on its own and says why.
  const reason = (e: unknown): 'forbidden' | 'failed' =>
    e instanceof OrgApiError && e.status === 403 ? 'forbidden' : 'failed';
  const [campaigns, accounts, members] = await Promise.all([
    api
      .listCampaigns({ brandId: id, status: 'all', limit: 100 })
      .then((r) => ({ ok: true as const, data: r.items }))
      .catch((e: unknown) => ({ ok: false as const, reason: reason(e) })),
    getStudioSocialApi()
      .then((s) => s.listAccounts())
      .then((data) => ({ ok: true as const, data }))
      .catch((e: unknown) => ({ ok: false as const, reason: reason(e) })),
    brand.canManage
      ? getAssignableMembers()
          .then((data) => ({ ok: true as const, data }))
          .catch((e: unknown) => ({ ok: false as const, reason: reason(e) }))
      : Promise.resolve({ ok: true as const, data: [] }),
  ]);
  return (
    <BrandDetailView
      brand={brand}
      campaigns={campaigns}
      assignable={
        accounts.ok
          ? {
              ok: true,
              data: accounts.data
                .filter((a) => a.brandId === null && a.status === 'connected')
                .map((a) => ({ id: a.id, provider: a.provider, name: a.displayName })),
            }
          : accounts
      }
      candidates={
        members.ok
          ? {
              ok: true,
              data: members.data.filter(
                (m) => !brand.members.some((b) => b.membershipId === m.membershipId),
              ),
            }
          : members
      }
    />
  );
}
