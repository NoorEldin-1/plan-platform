import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { ProjectNotFound } from '../../../../../components/planning/project-not-found';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import { ProfileView } from '../../../../../components/procedures/profile-view';
import '../../../../../components/planning/planning.css';
import '../../../../../components/procedures/procedures.css';
import { getProceduresApi } from '../../../../../lib/api/procedures.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('procedures.profile');
  return { title: t('title') };
}

/** The Profile tab of a project: environments and test accounts, structure, logic and marketing material. */
export default async function ProjectProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const [session, { id }, locale] = await Promise.all([getSession(), params, getLocale()]);
  if (session.mock || !hasPermission(session.permissions, 'procedure.read')) return <NoAccess />;
  const result = await load(async () => (await getProceduresApi()).getProfile(id));
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  return (
    <>
      {result.data.access === 'full' ? (
        <ProjectSubnav
          projectId={id}
          current="profile"
          showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
        />
      ) : null}
      <ProfileView profile={result.data} locale={locale === 'ar' ? 'ar' : 'en'} />
    </>
  );
}
