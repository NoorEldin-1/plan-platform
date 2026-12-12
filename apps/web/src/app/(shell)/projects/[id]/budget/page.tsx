import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { BudgetView } from '../../../../../components/planning/budget-view';
import { ProjectNotFound } from '../../../../../components/planning/project-not-found';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import '../../../../../components/planning/planning.css';
import '../../../../../components/projects/projects.css';
import { getPlanningApi } from '../../../../../lib/api/planning.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('planning.budget');
  return { title: t('title') };
}

export default async function ProjectBudgetPage({ params }: { params: Promise<{ id: string }> }) {
  const [session, { id }] = await Promise.all([getSession(), params]);
  if (!hasPermission(session.permissions, ['project.manage_budget', 'report.read']))
    return <NoAccess />;

  const result = await load(async () => (await getPlanningApi()).getBudget(id));
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  return (
    <>
      <ProjectSubnav projectId={id} current="budget" showBudget />
      <BudgetView
        projectId={id}
        budget={result.data}
        today={new Date().toISOString().slice(0, 10)}
      />
    </>
  );
}
