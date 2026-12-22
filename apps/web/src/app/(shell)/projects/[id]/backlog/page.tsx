import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { BacklogView } from '../../../../../components/planning/backlog-view';
import { ProjectNotFound } from '../../../../../components/planning/project-not-found';
import { loadAllTasks } from '../../../../../components/project-views/view-page';
import { parseFilters } from '../../../../../components/project-views/view-logic';
import { NewTaskButton } from '../../../../../components/tasks/new-task-modal';
import { WorkFrame } from '../../../../../components/work/work-frame';
import { inStage } from '../../../../../components/work/work-logic';
import '../../../../../components/planning/planning.css';
import '../../../../../components/projects/projects.css';
import { getPlanningApi } from '../../../../../lib/api/planning.server';
import { getProjectsApi } from '../../../../../lib/api/projects.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('planning.backlog');
  return { title: t('title') };
}

export default async function ProjectBacklogPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [session, { id }, raw] = await Promise.all([getSession(), params, searchParams]);
  if (!hasPermission(session.permissions, 'task.read')) return <NoAccess />;

  const result = await load(async () => {
    const api = await getPlanningApi();
    const [backlog, list, project, all] = await Promise.all([
      api.getBacklog(id),
      api.listSprints(id),
      (await getProjectsApi()).getProject(id),
      loadAllTasks(id),
    ]);
    const open = list.items.filter((s) => s.status !== 'closed');
    const sprints = await Promise.all(open.map((s) => api.getSprint(s.id)));
    const members = project.members.map((m) => ({
      membershipId: m.membershipId,
      displayName: m.displayName,
    }));
    if (!members.some((m) => m.membershipId === project.owner.membershipId))
      members.unshift({
        membershipId: project.owner.membershipId,
        displayName: project.owner.displayName,
      });
    return { backlog, sprints, members, project, tasks: all.tasks };
  });
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  const { backlog, sprints, members, project, tasks } = result.data;
  const filters = parseFilters({
    get: (k) => {
      const v = raw[k];
      return (Array.isArray(v) ? v[0] : v) ?? null;
    },
  });
  const stages = new Map(tasks.map((x) => [x.id, x.stageCode ?? null]));
  const items = backlog.items.filter((x) =>
    inStage({ stageCode: stages.get(x.id) ?? null }, filters.stage),
  );
  const canCreate = hasPermission(session.permissions, 'task.create') && !backlog.readOnly;
  return (
    <WorkFrame
      project={project}
      view="backlog"
      filters={filters}
      tasks={tasks}
      action={canCreate ? <NewTaskButton projectId={id} defaultStatus="backlog" /> : null}
    >
      <BacklogView
        projectId={id}
        backlog={{ ...backlog, items }}
        sprints={sprints}
        members={members}
        canBulk={
          hasPermission(session.permissions, ['task.update', 'task.assign', 'task.transition']) &&
          !backlog.readOnly
        }
        canCreate={canCreate}
      />
    </WorkFrame>
  );
}
