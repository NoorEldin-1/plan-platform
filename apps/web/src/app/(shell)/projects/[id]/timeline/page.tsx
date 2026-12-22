import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import '../../../../../components/planning/planning.css';
import '../../../../../components/projects/projects.css';
import { TimelineView } from '../../../../../components/timeline/timeline-view';
import '../../../../../components/timeline/timeline.css';
import { getDependenciesApi } from '../../../../../lib/api/dependencies.server';
import { getProjectsApi } from '../../../../../lib/api/projects.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('timeline');
  return { title: t('title') };
}

export default async function ProjectTimelinePage({ params }: { params: Promise<{ id: string }> }) {
  const [t, session, { id }] = await Promise.all([
    getTranslations('timeline'),
    getSession(),
    params,
  ]);
  if (!hasPermission(session.permissions, 'task.read')) return <NoAccess />;

  const result = await load(async () => {
    const [project, timeline] = await Promise.all([
      (await getProjectsApi()).getProject(id),
      (await getDependenciesApi()).getTimeline(id),
    ]);
    return { project, timeline };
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
            {t('backToProjects')}
          </Link>
        }
      />
    );
  }
  if (result.kind !== 'ok') return <LoadFailed />;
  const { project, timeline } = result.data;
  return (
    <>
      <ProjectSubnav
        projectId={id}
        current="timeline"
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
      />
      <TimelineView
        project={{
          id: project.id,
          code: project.code,
          title: project.title,
          titleAr: project.titleAr,
        }}
        timeline={timeline}
        today={new Date().toISOString().slice(0, 10)}
      />
    </>
  );
}
