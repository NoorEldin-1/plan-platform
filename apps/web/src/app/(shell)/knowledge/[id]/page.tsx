import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge } from '@plan/ui';
import {
  DocumentEditor,
  DocumentFiles,
  DocumentWorkflow,
} from '../../../../components/knowledge/knowledge-forms';
import { NotFoundView } from '../../../../components/not-found-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import '../../../../components/knowledge/knowledge.css';
import { getFilesApi } from '../../../../lib/api/files.server';
import type { FileItem } from '../../../../lib/api/files';
import { richParagraphs } from '../../../../lib/api/knowledge';
import { getKnowledgeApi } from '../../../../lib/api/workspace.server';
import { hasPermission } from '../../../../lib/permissions';
import { getFormat } from '../../../../lib/server-format';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('knowledge');
  return { title: t('title') };
}

export default async function DocumentPage({ params }: { params: Promise<{ id: string }> }) {
  const [{ id }, t, session, f] = await Promise.all([
    params,
    getTranslations('knowledge'),
    getSession(),
    getFormat(),
  ]);
  if (!hasPermission(session.permissions, 'knowledge.read')) {
    return (
      <>
        <PageHead title={t('title')} sub={t('sub')} />
        <NoAccess />
      </>
    );
  }
  const result = await load(async () => (await getKnowledgeApi()).getDocument(id));
  if (result.kind === 'notFound') return <NotFoundView />;
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind !== 'ok') return <LoadFailed />;
  const d = result.data;
  const files: FileItem[] | null = hasPermission(session.permissions, 'file.read')
    ? await getFilesApi()
        .then((api) => api.listFiles({ resourceType: 'knowledge_document', resourceId: d.id }))
        .catch(() => null)
    : [];
  const paragraphs = richParagraphs(d.body);
  const canManage =
    d.canEdit || d.canReview || hasPermission(session.permissions, 'knowledge.manage');
  return (
    <>
      <PageHead title={d.title} sub={`${d.author.displayName} · ${f.dateLong(d.updatedAt)}`} />
      <p>
        <Link href={d.folderId ? `/knowledge?folder=${d.folderId}` : '/knowledge'}>
          {t('back')}
        </Link>{' '}
        · <Badge>{t(`kind.${d.kind}`)}</Badge> <Badge tone="dark">{t(`status.${d.status}`)}</Badge>
      </p>
      {d.reviewNote ? (
        <p className="muted" dir="auto">
          {t('reviewNote')}: {d.reviewNote}
        </p>
      ) : null}
      {d.canEdit ? (
        <DocumentEditor
          id={d.id}
          version={d.version}
          title={d.title}
          text={paragraphs.join('\n\n')}
        />
      ) : (
        <div className="kb-body" data-testid="document-body" dir="auto">
          {paragraphs.length ? (
            paragraphs.map((p, i) => <p key={i}>{p}</p>)
          ) : (
            <p className="muted">{t('noBody')}</p>
          )}
        </div>
      )}
      <div style={{ marginBlock: 20 }}>
        <DocumentWorkflow
          id={d.id}
          version={d.version}
          kind={d.kind}
          status={d.status}
          canEdit={d.canEdit}
          canReview={d.canReview}
          canManage={canManage}
        />
      </div>
      {files !== undefined && hasPermission(session.permissions, 'file.read') ? (
        <DocumentFiles
          documentId={d.id}
          initial={files}
          canUpload={d.canEdit && hasPermission(session.permissions, 'file.upload')}
        />
      ) : null}
    </>
  );
}
