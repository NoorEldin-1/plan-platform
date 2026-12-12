import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed } from '../../../components/organization/page-state';
import { PortalProjectsView } from '../../../components/portal/portal-projects-view';
import { OrgApiError } from '../../../lib/api/org';
import { getPortalApi } from '../../../lib/api/portal.server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('portal.projects');
  return { title: t('title') };
}

export default async function PortalHomePage() {
  try {
    const { items } = await (await getPortalApi()).listProjects();
    return <PortalProjectsView projects={items} />;
  } catch (e) {
    if (e instanceof OrgApiError && e.status === 403) return <PortalProjectsView projects={[]} />;
    return <LoadFailed />;
  }
}
