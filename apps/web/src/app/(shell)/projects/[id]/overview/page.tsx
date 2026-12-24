import type { Metadata } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { ProjectDiscussion } from '../../../../../components/comments/project-discussion';
import { ProjectFiles } from '../../../../../components/files/project-files';
import '../../../../../components/procedures/procedures.css';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import '../../../../../components/planning/planning.css';
import { loadAllTasks } from '../../../../../components/project-views/view-page';
import { ProjectAnalysisCard } from '../../../../../components/projects/project-analysis';
import { ProjectBrief } from '../../../../../components/projects/project-brief';
import { ProjectOverview } from '../../../../../components/projects/project-overview';
import '../../../../../components/projects/projects.css';
import { getOrgApi } from '../../../../../lib/api/org.server';
import { getProceduresApi } from '../../../../../lib/api/procedures.server';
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
  const [t, session, { id }, locale] = await Promise.all([
    getTranslations('projects'),
    getSession(),
    params,
    getLocale(),
  ]);
  if (!hasPermission(session.permissions, 'project.read')) return <NoAccess />;

  const result = await load(async () => {
    const detail = await (await getProjectsApi()).getProject(id);
    // The department name is shown on the page; editors also pick from the whole list.
    const departments =
      detail.departmentId || detail.capabilities.update
        ? await (await getOrgApi()).listDepartments({ limit: 100 }).catch(() => ({ items: [] }))
        : { items: [] };
    // Health is a nicety of the overview: when it cannot be read the rest of the page still shows.
    const health = await getProjectHealthApi()
      .then((api) => api.getHealth(id))
      .catch(() => null);
    // The team editor needs the organization's people; only offered to those who may manage the team.
    const teamCandidates = detail.capabilities.manageMembers
      ? await (
          await getOrgApi()
        )
          .listMembers({ status: 'active', limit: 100 })
          .then((r) =>
            r.items.map((m) => ({ id: m.id, displayName: m.displayName, email: m.email })),
          )
          .catch(() => null)
      : null;
    // Delivery procedure (v1.2): progress and the status line, when the project follows a procedure.
    const procedure =
      detail.procedure && !session.mock && hasPermission(session.permissions, 'procedure.read')
        ? await getProceduresApi()
            .then((api) => api.getProjectProcedure(id))
            .catch(() => null)
        : null;
    const tasks = hasPermission(session.permissions, 'task.read')
      ? await loadAllTasks(id)
          .then((x) => x.tasks)
          .catch(() => null)
      : null;
    return {
      detail,
      tasks,
      procedure,
      health,
      teamCandidates,
      departments: departments.items.map((d) => ({ id: d.id, name: d.name })),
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
      <ProjectSubnav
        projectId={id}
        current="overview"
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
      />
      <ProjectOverview
        project={result.data.detail}
        departmentName={result.data.departmentName}
        health={result.data.health}
        teamCandidates={result.data.teamCandidates}
        departments={result.data.departments}
      >
        <ProjectAnalysisCard projectId={id} />
        <ProjectBrief
          project={result.data.detail}
          procedure={result.data.procedure}
          tasks={result.data.tasks}
          session={session}
          locale={locale === 'ar' ? 'ar' : 'en'}
        />
      </ProjectOverview>
      <ProjectFiles
        deliverables={result.data.detail.deliverables.map((d) => ({ id: d.id, name: d.name }))}
        readOnly={result.data.detail.readOnly}
        canDelete={result.data.detail.capabilities.deleteFiles && !result.data.detail.readOnly}
      />
      <ProjectDiscussion projectId={id} readOnly={result.data.detail.readOnly} />
    </>
  );
}
