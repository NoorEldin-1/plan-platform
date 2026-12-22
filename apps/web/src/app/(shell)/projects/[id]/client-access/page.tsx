import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ClientAccessView } from '../../../../../components/portal/client-access-view';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { ProjectNotFound } from '../../../../../components/planning/project-not-found';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import '../../../../../components/planning/planning.css';
import '../../../../../components/portal/portal.css';
import '../../../../../components/projects/projects.css';
import { getPortalApi } from '../../../../../lib/api/portal.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('clientAccess');
  return { title: t('title') };
}

export default async function ClientAccessPage({ params }: { params: Promise<{ id: string }> }) {
  const [session, { id }] = await Promise.all([getSession(), params]);
  if (!hasPermission(session.permissions, 'client.manage_access')) return <NoAccess />;
  const result = await load(async () => (await getPortalApi()).accessOverview(id));
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  return (
    <>
      <ProjectSubnav
        projectId={id}
        current="settings"
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
      />
      <ClientAccessView projectId={id} overview={result.data} />
    </>
  );
}
