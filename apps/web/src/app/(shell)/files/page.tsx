import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, EmptyState } from '@plan/ui';
import { LoadFailed, NoAccess, PageHead } from '../../../components/organization/page-state';
import '../../../components/knowledge/knowledge.css';
import type { FileItem } from '../../../lib/api/files';
import { getFilesApi } from '../../../lib/api/files.server';
import { getKnowledgeApi } from '../../../lib/api/workspace.server';
import { hasPermission } from '../../../lib/permissions';
import { getFormat } from '../../../lib/server-format';
import { getSession } from '../../../lib/session';
import { load } from '../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('files');
  return { title: t('pageTitle') };
}

const MAX_DOCUMENTS = 25;

/**
 * Files (task 3.13): the attachments of the knowledge documents the caller may read. Both the document list and each
 * file list are authorized by the API, so a file of an invisible document never appears here.
 */
export default async function FilesPage() {
  const [t, session, f] = await Promise.all([getTranslations('files'), getSession(), getFormat()]);
  const head = <PageHead title={t('pageTitle')} sub={t('pageSub')} />;
  if (
    !hasPermission(session.permissions, ['knowledge.read']) ||
    !hasPermission(session.permissions, 'file.read')
  ) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const docs = await load(async () =>
    (await getKnowledgeApi()).listDocuments({ status: 'published' }),
  );
  if (docs.kind === 'noAccess' || docs.kind === 'notFound') {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  if (docs.kind !== 'ok') {
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  }
  const api = await getFilesApi().catch(() => null);
  const rows = await Promise.all(
    docs.data.items.slice(0, MAX_DOCUMENTS).map(async (d) => ({
      doc: d,
      files: api
        ? await api
            .listFiles({ resourceType: 'knowledge_document', resourceId: d.id })
            .catch((): FileItem[] => [])
        : [],
    })),
  );
  const withFiles = rows.filter((r) => r.files.length > 0);
  return (
    <>
      {head}
      {withFiles.length ? (
        <ul className="kb-list" data-testid="files-list">
          {withFiles.flatMap(({ doc, files }) =>
            files.map((file) => (
              <li key={file.id} className="row between wrap" data-testid="file-row">
                <span>
                  <b dir="auto">{file.fileName}</b>
                  <br />
                  <Link href={`/knowledge/${doc.id}`} dir="auto" className="muted">
                    {doc.title}
                  </Link>
                </span>
                <span className="row gap-sm muted">
                  <Badge tone={file.status === 'clean' ? 'green' : 'amber'}>
                    {t(`status.${file.status}`)}
                  </Badge>
                  {f.num(Math.round(file.sizeBytes / 1024))} KB · {f.dateLong(file.createdAt)}
                </span>
              </li>
            )),
          )}
        </ul>
      ) : (
        <EmptyState icon="file" title={t('pageEmptyTitle')} description={t('pageEmptyText')} />
      )}
    </>
  );
}
