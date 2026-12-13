import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CampaignDetailView } from '../../../../../components/studio/campaign-detail-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { OrgApiError } from '../../../../../lib/api/org';
import { getStudioApi } from '../../../../../lib/api/studio.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioHub.campaign');
  return { title: t('title') };
}

export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, session, { id }] = await Promise.all([
    getTranslations('studioHub.campaign'),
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
  try {
    const api = await getStudioApi();
    const campaign = await api.getCampaign(id);
    const brand = await api.getBrand(campaign.brandId);
    return <CampaignDetailView campaign={campaign} brandArchived={brand.status === 'archived'} />;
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
}
