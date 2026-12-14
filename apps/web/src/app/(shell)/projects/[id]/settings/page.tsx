import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { ProjectNotFound } from '../../../../../components/planning/project-not-found';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import { TaskTemplatesPanel } from '../../../../../components/tasks/task-templates-panel';
import '../../../../../components/planning/planning.css';
import '../../../../../components/projects/projects.css';
import { getProjectsApi } from '../../../../../lib/api/projects.server';
import { getTaskTemplatesApi } from '../../../../../lib/api/task-templates.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('projectSettings');
  return { title: t('title') };
}

export default async function ProjectSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const [session, { id }, t] = await Promise.all([
    getSession(),
    params,
    getTranslations('projectSettings'),
  ]);
  if (!hasPermission(session.permissions, 'project.read')) return <NoAccess />;

  const result = await load(async () => {
    const [project, templates] = await Promise.all([
      (await getProjectsApi()).getProject(id),
      hasPermission(session.permissions, 'task.read')
        ? getTaskTemplatesApi()
            .then((api) => api.listTemplates(id))
            .catch(() => [])
        : Promise.resolve([]),
    ]);
    return { project, templates };
  });
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  const { project, templates } = result.data;
  const members = project.members.map((m) => ({
    membershipId: m.membershipId,
    displayName: m.displayName,
  }));
  return (
    <>
      <ProjectSubnav
        projectId={id}
        current="settings"
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
      />
      <div className="pj-set">
        <h1 className="h2">{t('title')}</h1>
        <TaskTemplatesPanel
          projectId={id}
          templates={templates}
          members={members}
          canCreate={hasPermission(session.permissions, 'task.create')}
          readOnly={project.readOnly}
        />
      </div>
    </>
  );
}
