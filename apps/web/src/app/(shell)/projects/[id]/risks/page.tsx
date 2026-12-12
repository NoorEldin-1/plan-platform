import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { ProjectNotFound } from '../../../../../components/planning/project-not-found';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import { RisksView } from '../../../../../components/planning/risks-view';
import '../../../../../components/planning/planning.css';
import '../../../../../components/projects/projects.css';
import { getPlanningApi } from '../../../../../lib/api/planning.server';
import { getProjectsApi } from '../../../../../lib/api/projects.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('planning.risks');
  return { title: t('title') };
}

export default async function ProjectRisksPage({ params }: { params: Promise<{ id: string }> }) {
  const [session, { id }] = await Promise.all([getSession(), params]);
  if (!hasPermission(session.permissions, 'project.read')) return <NoAccess />;

  const result = await load(async () => {
    const api = await getPlanningApi();
    const [project, risks, changes, budget] = await Promise.all([
      (await getProjectsApi()).getProject(id),
      api.listRisks(id),
      api.listChangeRequests(id).catch(() => null),
      api.getBudget(id).catch(() => null),
    ]);
    return { project, risks, changes, budget };
  });
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  const { project, risks, changes, budget } = result.data;
  const members = project.members.map((m) => ({
    membershipId: m.membershipId,
    displayName: m.displayName,
  }));
  if (!members.some((m) => m.membershipId === project.owner.membershipId)) {
    members.unshift({
      membershipId: project.owner.membershipId,
      displayName: project.owner.displayName,
    });
  }
  const me = project.members.find((m) => m.userId === session.user.id)?.membershipId ?? null;
  return (
    <>
      <ProjectSubnav
        projectId={id}
        current="risks"
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
      />
      <RisksView
        projectId={id}
        risks={risks}
        members={members}
        currentMembershipId={me}
        changeRequests={changes}
        currency={budget?.currency ?? null}
      />
    </>
  );
}
