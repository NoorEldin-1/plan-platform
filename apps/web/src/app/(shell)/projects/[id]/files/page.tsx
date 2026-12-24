import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';
import { AddDeliverable } from '../../../../../components/files/add-deliverable';
import { FileLibrary } from '../../../../../components/files/file-library';
import '../../../../../components/files/files.css';
import { loadLibrary } from '../../../../../components/files/library.server';
import { ProjectFiles } from '../../../../../components/files/project-files';
import { LoadFailed, NoAccess } from '../../../../../components/organization/page-state';
import { ProjectNotFound } from '../../../../../components/planning/project-not-found';
import { ProjectSubnav } from '../../../../../components/planning/project-subnav';
import '../../../../../components/planning/planning.css';
import '../../../../../components/projects/projects.css';
import { getProjectsApi } from '../../../../../lib/api/projects.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('files');
  return { title: t('title') };
}

/** The project's Files tab: every deliverable with its immutable file versions and the upload area. */
export default async function ProjectFilesPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, tl, session, { id }] = await Promise.all([
    getTranslations('files'),
    getTranslations('fileLibrary'),
    getSession(),
    params,
  ]);
  // Same rule as the tab in the project sub-navigation; the API still decides which project the caller may open.
  if (!hasPermission(session.permissions, 'file.read')) return <NoAccess />;

  const result = await load(async () => (await getProjectsApi()).getProject(id));
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  const project = result.data;
  const canDelete = project.capabilities.deleteFiles && !project.readOnly;
  const library = session.mock ? null : await loadLibrary('project', id).catch(() => null);
  return (
    <>
      <ProjectSubnav
        projectId={id}
        current="files"
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
      />
      <h1 className="h2">{tl('projectTitle')}</h1>
      {library ? (
        <FileLibrary
          resourceType="project"
          resourceId={id}
          files={library.files}
          previews={library.previews}
          canUpload={hasPermission(session.permissions, 'file.upload') && !project.readOnly}
          canDelete={canDelete}
          emptyTitle={tl('emptyTitle')}
          emptyText={tl('emptyText')}
        />
      ) : null}
      {hasPermission(session.permissions, 'project.update') && !project.readOnly ? (
        <AddDeliverable projectId={id} />
      ) : null}
      {project.deliverables.length === 0 ? (
        <EmptyState
          icon="folder"
          title={t('projectEmptyTitle')}
          description={t('projectEmptyText')}
        />
      ) : (
        <ProjectFiles
          deliverables={project.deliverables.map((d) => ({ id: d.id, name: d.name }))}
          readOnly={project.readOnly}
          canDelete={canDelete}
        />
      )}
    </>
  );
}
