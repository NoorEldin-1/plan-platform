import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';
import { PlanTabs } from '../../../components/content-plan/plan-tabs';
import { FileLibrary } from '../../../components/files/file-library';
import '../../../components/files/files.css';
import '../../../components/content-plan/content-plan.css';
import { loadLibrary } from '../../../components/files/library.server';
import { LoadFailed, NoAccess, PageHead } from '../../../components/organization/page-state';
import { StudioProjectPicker } from '../../../components/studio/project-picker';
import { getProjectsApi } from '../../../lib/api/projects.server';
import { hasPermission } from '../../../lib/permissions';
import { getSession } from '../../../lib/session';
import { load } from '../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioLibrary');
  return { title: t('title') };
}

/** The Studio: the images, designs and files of each project, kept for its marketing. */
export default async function StudioPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [t, session, sp, locale] = await Promise.all([
    getTranslations('studioLibrary'),
    getSession(),
    searchParams,
    getLocale(),
  ]);
  // The Studio opens on the content plan; the library keeps its own address and every link to a project's files.
  if (!sp.project && sp.tab !== 'files' && hasPermission(session.permissions, 'social.read'))
    redirect('/studio/plan');
  const head = (
    <>
      <PageHead title={t('title')} sub={t('sub')} />
      <PlanTabs />
    </>
  );
  if (!hasPermission(session.permissions, 'file.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const wanted = Array.isArray(sp.project) ? sp.project[0] : sp.project;
  const result = await load(async () => {
    const api = await getProjectsApi();
    const { items } = await api.listProjects({ limit: 100 });
    const listed = wanted ? items.find((p) => p.id === wanted) : items[0];
    // A linked project may be beyond the first page: read it on its own.
    const project = listed ?? (wanted ? await api.getProject(wanted) : null);
    const projects = project && !listed ? [project, ...items] : items;
    const library =
      project && !session.mock ? await loadLibrary('project_studio', project.id) : null;
    return { projects, project, library };
  });
  if (result.kind !== 'ok') {
    return (
      <>
        {head}
        {result.kind === 'noAccess' || result.kind === 'notFound' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
  const { projects, project, library } = result.data;
  if (!project) {
    return (
      <>
        {head}
        <EmptyState
          icon="folder"
          title={t('noProjectsTitle')}
          description={t('noProjectsText')}
          action={
            <Link href="/projects" className="btn">
              {t('openProjects')}
            </Link>
          }
        />
      </>
    );
  }
  const name = (p: { title: string; titleAr: string | null }) =>
    locale === 'ar' && p.titleAr ? p.titleAr : p.title;
  return (
    <div className="stack" data-testid="studio">
      {head}
      <div className="row wrap st-pick">
        <StudioProjectPicker
          value={project.id}
          projects={projects.map((p) => ({ id: p.id, label: `${p.code} · ${name(p)}` }))}
        />
        <Link className="btn" href={`/projects/${encodeURIComponent(project.id)}/overview`}>
          {t('openProject')}
        </Link>
      </div>
      <FileLibrary
        key={project.id}
        resourceType="project_studio"
        resourceId={project.id}
        files={library?.files ?? []}
        previews={library?.previews ?? {}}
        canUpload={
          !session.mock &&
          hasPermission(session.permissions, 'file.upload') &&
          project.status !== 'archived'
        }
        canDelete={
          !session.mock && project.capabilities.deleteFiles && project.status !== 'archived'
        }
        emptyTitle={t('emptyTitle')}
        emptyText={t('emptyText')}
      />
    </div>
  );
}
