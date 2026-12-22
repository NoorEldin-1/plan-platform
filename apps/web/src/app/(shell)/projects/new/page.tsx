import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { ProjectWizard } from '../../../../components/projects/project-wizard';
import '../../../../components/projects/projects.css';
import { getOrgApi } from '../../../../lib/api/org.server';
import { getProjectsApi } from '../../../../lib/api/projects.server';
import { getProceduresApi } from '../../../../lib/api/procedures.server';
import { isFeatureOn } from '../../../../lib/feature-flags';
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
    // Delivery procedures: only for a real session with the feature on and the read permission.
    const procedure =
      !session.mock &&
      isFeatureOn(session.featureFlags, 'procedures') &&
      hasPermission(session.permissions, 'procedure.read')
        ? await (async () => {
            const api = await getProceduresApi();
            const [procTemplates, roleDefaults, teams] = await Promise.all([
              api.listTemplates(),
              api.getRoleDefaults(),
              (await getOrgApi())
                .listTeams({ limit: 100 })
                .then((p) => p.items)
                .catch(() => []),
            ]);
            return {
              templates: procTemplates,
              roleDefaults,
              teams: teams.map((x) => ({ id: x.id, label: x.name })),
            };
          })().catch(() => undefined)
        : undefined;
    return { templates, members: members.items, departments: departments.items, procedure };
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
        canUpload={!session.mock && hasPermission(session.permissions, 'file.upload')}
        {...(result.data.procedure ? { procedure: result.data.procedure } : {})}
      />
    </>
  );
}
