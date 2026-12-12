import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { ProjectNotFound } from '../../../../../components/planning/project-not-found';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import { SprintsView } from '../../../../../components/planning/sprints-view';
import '../../../../../components/planning/planning.css';
import '../../../../../components/projects/projects.css';
import { getPlanningApi } from '../../../../../lib/api/planning.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('planning.sprints');
  return { title: t('title') };
}

export default async function ProjectSprintsPage({ params }: { params: Promise<{ id: string }> }) {
  const [session, { id }] = await Promise.all([getSession(), params]);
  if (!hasPermission(session.permissions, 'task.read')) return <NoAccess />;

  const result = await load(async () => {
    const api = await getPlanningApi();
    const list = await api.listSprints(id);
    const sprints = await Promise.all(list.items.map((s) => api.getSprint(s.id)));
    return { list, sprints };
  });
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  return (
    <>
      <ProjectSubnav
        projectId={id}
        current="sprints"
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
      />
      <SprintsView
        projectId={id}
        sprints={result.data.sprints}
        canPlan={result.data.list.canPlan}
        today={new Date().toISOString().slice(0, 10)}
      />
    </>
  );
}
