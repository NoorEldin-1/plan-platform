import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, EmptyState } from '@plan/ui';
import '../../../../components/knowledge/knowledge.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getMyWorkApi } from '../../../../lib/api/my-work.server';
import { hasPermission } from '../../../../lib/permissions';
import { getFormat } from '../../../../lib/server-format';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('myWork.documents');
  return { title: t('title') };
}

const STATUS_TONE: Record<string, 'green' | 'amber' | 'gray'> = {
  published: 'green',
  in_review: 'amber',
  draft: 'gray',
  archived: 'gray',
};

/** "My documents": knowledge documents the caller wrote or has to review. */
export default async function MyDocumentsPage() {
  const [t, tk, f, session] = await Promise.all([
    getTranslations('myWork.documents'),
    getTranslations('knowledge'),
    getFormat(),
    getSession(),
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'knowledge.read'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const result = await load(async () => (await getMyWorkApi()).myDocuments({ status: 'all' }));
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  const { items } = result.data;
  return (
    <>
      {head}
      {items.length === 0 ? (
        <Card>
          <EmptyState icon="file" title={t('emptyTitle')} description={t('emptyText')} />
        </Card>
      ) : (
        <Card>
          <ul className="mw-list" aria-label={t('listLabel')} data-testid="my-document-list">
            {items.map((d) => (
              <li key={d.id} className="mw-row" data-testid="my-document">
                <div className="mw-main">
                  <Link href={`/knowledge/${d.id}`} dir="auto">
                    {d.title}
                  </Link>
                  <span className="mw-sub muted">
                    {tk(`kind.${d.kind}`)} ·{' '}
                    {d.relation === 'author' ? t('relationAuthor') : t('relationReviewer')}
                    {d.department ? ` · ${d.department.name}` : ''}
                  </span>
                </div>
                <Badge tone={STATUS_TONE[d.status] ?? 'gray'} dot>
                  {tk(`status.${d.status}` as 'status.draft')}
                </Badge>
                <span className="mw-due muted">{f.date(d.updatedAt)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}
