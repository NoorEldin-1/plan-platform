import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { EmptyState } from '@plan/ui';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import {
  CreateDocumentForm,
  CreateFolderForm,
} from '../../../../components/knowledge/knowledge-forms';
import {
  DocumentList,
  FolderTree,
  SearchResults,
} from '../../../../components/knowledge/knowledge-views';
import '../../../../components/knowledge/knowledge.css';
import { getOrgApi } from '../../../../lib/api/org.server';
import { getKnowledgeApi } from '../../../../lib/api/workspace.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('knowledge');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Knowledge base (task 3.13): folders, documents, articles and full-text search, all permission-filtered by the API. */
export default async function KnowledgePage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('knowledge'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'knowledge.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const q = one(sp.q).trim().slice(0, 200);
  const folderParam = one(sp.folder);
  const folderId = UUID.test(folderParam) ? folderParam.toLowerCase() : null;

  const [folders, docs, hits, departments] = await Promise.all([
    load(async () => (await getKnowledgeApi()).listFolders()),
    q
      ? Promise.resolve(null)
      : load(async () => (await getKnowledgeApi()).listDocuments(folderId ? { folderId } : {})),
    q ? load(async () => (await getKnowledgeApi()).search(q)) : Promise.resolve(null),
    load(async () => (await getOrgApi()).listDepartments({ limit: 100 })),
  ]);
  if (folders.kind === 'noAccess' || folders.kind === 'notFound') {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  if (folders.kind !== 'ok' || (docs && docs.kind !== 'ok') || (hits && hits.kind !== 'ok')) {
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  }
  const canCreate = folders.data.canCreate;
  return (
    <>
      {head}
      <form className="kb-search" role="search" action="/knowledge" method="get">
        <label className="sr-only" htmlFor="kb-q">
          {t('search')}
        </label>
        <input
          id="kb-q"
          name="q"
          type="search"
          className="input"
          defaultValue={q}
          placeholder={t('searchPlaceholder')}
          maxLength={200}
        />
        <button type="submit" className="btn btn-dark">
          {t('search')}
        </button>
      </form>
      <div className="kb-layout">
        <FolderTree folders={folders.data.items} current={folderId} />
        <div>
          {hits && hits.kind === 'ok' ? (
            hits.data.items.length ? (
              <SearchResults hits={hits.data.items} />
            ) : (
              <EmptyState
                icon="search"
                title={t('noResultsTitle')}
                description={t('noResultsText', { q })}
              />
            )
          ) : docs && docs.kind === 'ok' ? (
            docs.data.items.length ? (
              <DocumentList items={docs.data.items} />
            ) : (
              <EmptyState icon="book" title={t('emptyTitle')} description={t('emptyText')} />
            )
          ) : null}
          {canCreate && !q ? (
            <div className="stack" style={{ marginBlockStart: 24, gap: 24 }}>
              <CreateDocumentForm folderId={folderId} />
              <CreateFolderForm
                parentId={folderId}
                departments={
                  departments.kind === 'ok'
                    ? departments.data.items.map((d) => ({ id: d.id, name: d.name }))
                    : []
                }
              />
            </div>
          ) : null}
        </div>
      </div>
    </>
  );
}
