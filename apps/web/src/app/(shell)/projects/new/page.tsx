import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { ProjectWizard } from '../../../../components/projects/project-wizard';
import '../../../../components/projects/projects.css';
import { getOrgApi } from '../../../../lib/api/org.server';
import { getProjectsApi } from '../../../../lib/api/projects.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('projects');
  return { title: t('newTitle') };
}

export default async function NewProjectPage() {
  const [t, session] = await Promise.all([getTranslations('projects'), getSession()]);
  const head = <PageHead title={t('newTitle')} sub={t('newSub')} />;
  if (!hasPermission(session.permissions, 'project.create')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const result = await load(async () => {
    const [templates, members, departments] = await Promise.all([
      (await getProjectsApi()).listTemplates(),
      (await getOrgApi()).listMembers({ status: 'active', limit: 100 }),
      (await getOrgApi()).listDepartments({ limit: 100 }),
    ]);
    return { templates, members: members.items, departments: departments.items };
  });
  if (result.kind === 'noAccess') {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  if (result.kind !== 'ok') {
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  }
  return (
    <>
      {head}
      <ProjectWizard
        templates={result.data.templates}
        members={result.data.members}
        departments={result.data.departments.map((d) => ({ id: d.id, name: d.name }))}
        currentUserId={session.user.id}
      />
    </>
  );
}
