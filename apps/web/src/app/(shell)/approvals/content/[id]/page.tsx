import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { ContentApprovalPreviewView } from '../../../../../components/approvals/content-preview';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { getContentApprovalsApi } from '../../../../../lib/api/content-approvals.server';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('approvals.content');
  return { title: t('pageTitle') };
}

/** The exact-version preview of a content approval request (id = the approval request id). */
export default async function ContentApprovalPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, { id }] = await Promise.all([getTranslations('approvals.content'), params]);
  const result = await load(async () => (await getContentApprovalsApi()).preview(id));
  const head = <PageHead title={t('pageTitle')} sub={t('pageSub')} />;
  if (result.kind === 'noAccess')
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  if (result.kind === 'notFound') notFound();
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  return <ContentApprovalPreviewView preview={result.data} />;
}
