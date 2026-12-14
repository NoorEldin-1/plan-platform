import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { ProjectDiscussion } from '../../../../../components/comments/project-discussion';
import { ProjectFiles } from '../../../../../components/files/project-files';
import { ProjectOverview } from '../../../../../components/projects/project-overview';
import '../../../../../components/projects/projects.css';
import { getOrgApi } from '../../../../../lib/api/org.server';
import { getProjectHealthApi } from '../../../../../lib/api/project-health.server';
import { getProjectsApi } from '../../../../../lib/api/projects.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('projects');
  return { title: t('title') };
}

export default async function ProjectOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, session, { id }] = await Promise.all([
    getTranslations('projects'),
    getSession(),
    params,
  ]);
  if (!hasPermission(session.permissions, 'project.read')) return <NoAccess />;

  const result = await load(async () => {
    const detail = await (await getProjectsApi()).getProject(id);
    const departments = detail.departmentId
      ? await (await getOrgApi()).listDepartments({ limit: 100 }).catch(() => ({ items: [] }))
      : { items: [] };
    // Health is a nicety of the overview: when it cannot be read the rest of the page still shows.
    const health = await getProjectHealthApi()
      .then((api) => api.getHealth(id))
      .catch(() => null);
    return {
      detail,
      health,
      departmentName: departments.items.find((d) => d.id === detail.departmentId)?.name ?? null,
    };
  });
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') {
    return (
      <EmptyState
        icon="folder"
        title={t('notFoundTitle')}
        description={t('notFoundText')}
        action={
          <Link href="/projects" className="btn">
            {t('backToList')}
          </Link>
        }
      />
    );
  }
  if (result.kind !== 'ok') return <LoadFailed />;
  return (
    <>
      <ProjectOverview
        project={result.data.detail}
        departmentName={result.data.departmentName}
        health={result.data.health}
        canViewBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
        canManageClientAccess={hasPermission(session.permissions, 'client.manage_access')}
      />
      <ProjectFiles
        deliverables={result.data.detail.deliverables.map((d) => ({ id: d.id, name: d.name }))}
        readOnly={result.data.detail.readOnly}
      />
      <ProjectDiscussion projectId={id} readOnly={result.data.detail.readOnly} />
    </>
  );
}
