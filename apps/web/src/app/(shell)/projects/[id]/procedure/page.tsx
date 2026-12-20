import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { ProjectNotFound } from '../../../../../components/planning/project-not-found';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import { ProcedureView } from '../../../../../components/procedures/procedure-view';
import '../../../../../components/planning/planning.css';
import '../../../../../components/procedures/procedures.css';
import { getProceduresApi } from '../../../../../lib/api/procedures.server';
import { getProjectsApi } from '../../../../../lib/api/projects.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('procedures.tab');
  return { title: t('title') };
}

/** The Procedure tab of a project: phases, stages and gates, progress and the status line, the tailoring log. */
export default async function ProjectProcedurePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const [session, { id }, locale] = await Promise.all([getSession(), params, getLocale()]);
  if (session.mock || !hasPermission(session.permissions, 'procedure.read')) return <NoAccess />;
  const result = await load(async () => {
    const project = await (await getProjectsApi()).getProject(id);
    const procedure = project.procedure
      ? await (await getProceduresApi()).getProjectProcedure(id)
      : null;
    return { project, procedure };
  });
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  const { project, procedure } = result.data;
  if (!procedure) return <ProjectNotFound />;
  const people = Object.fromEntries(
    project.members.map((m) => [m.membershipId, m.displayName] as const),
  );
  return (
    <>
      <ProjectSubnav
        projectId={id}
        current="procedure"
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
      />
      <ProcedureView procedure={procedure} people={people} locale={locale === 'ar' ? 'ar' : 'en'} />
    </>
  );
}
