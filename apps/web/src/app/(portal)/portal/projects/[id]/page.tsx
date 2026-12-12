import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed } from '../../../../../components/organization/page-state';
import { PortalProjectNotFound } from '../../../../../components/portal/portal-not-found';
import { PortalProjectView } from '../../../../../components/portal/portal-project-view';
import { OrgApiError } from '../../../../../lib/api/org';
import { getPortalApi } from '../../../../../lib/api/portal.server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('portal.project');
  return { title: t('title') };
}

export default async function PortalProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const data = await (await getPortalApi()).getProject(id);
    return <PortalProjectView data={data} />;
  } catch (e) {
    if (
      e instanceof OrgApiError &&
      (e.status === 404 || e.status === 403 || e.code === 'INVALID_ID')
    )
      return <PortalProjectNotFound />;
    return <LoadFailed />;
  }
}
