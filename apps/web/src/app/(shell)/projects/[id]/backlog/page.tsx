import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { BacklogView } from '../../../../../components/planning/backlog-view';
import { ProjectNotFound } from '../../../../../components/planning/project-not-found';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import '../../../../../components/planning/planning.css';
import '../../../../../components/projects/projects.css';
import { getPlanningApi } from '../../../../../lib/api/planning.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('planning.backlog');
  return { title: t('title') };
}

export default async function ProjectBacklogPage({ params }: { params: Promise<{ id: string }> }) {
  const [session, { id }] = await Promise.all([getSession(), params]);
  if (!hasPermission(session.permissions, 'task.read')) return <NoAccess />;

  const result = await load(async () => {
    const api = await getPlanningApi();
    const [backlog, list] = await Promise.all([api.getBacklog(id), api.listSprints(id)]);
    const open = list.items.filter((s) => s.status !== 'closed');
    const sprints = await Promise.all(open.map((s) => api.getSprint(s.id)));
    return { backlog, sprints };
  });
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  return (
    <>
      <ProjectSubnav
        projectId={id}
        current="backlog"
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
      />
      <BacklogView
        projectId={id}
        backlog={result.data.backlog}
        sprints={result.data.sprints}
        canCreate={
          hasPermission(session.permissions, 'task.create') && !result.data.backlog.readOnly
        }
      />
    </>
  );
}
