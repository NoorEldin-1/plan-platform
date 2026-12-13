import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { OrgApiError } from '../../../../../lib/api/org';
import { getContentApi } from '../../../../../lib/api/content.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { notFound, redirect } from 'next/navigation';
import { PostEditor } from '../../../../../components/studio-content/post-editor';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioContent.editor');
  return { title: t('title') };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, session, { id }] = await Promise.all([
    getTranslations('studioContent.editor'),
    getSession(),
    params,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'studio.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  if (!UUID.test(id)) notFound();
  try {
    const api = await getContentApi();
    const post = await api.getPost(id);
    const [brands, campaigns, accounts, versions, approvals, members, limits, jobs] =
      await Promise.all([
        api.listBrands(),
        api.listCampaigns(post.brandId),
        api.listAccounts(post.brandId),
        api.listVersions(id),
        api.listPostApprovals(id),
        api.listMembers(),
        api.listProviderLimits().catch(() => []),
        api.listPostJobs(id).catch(() => []),
      ]);
    // the newest request carries the steps and approvers; a caller who may not see it just gets no panel
    const request = approvals[0]
      ? await api.getApprovalRequest(approvals[0].requestId).catch(() => null)
      : null;
    return (
      <>
        <PageHead title={post.title} sub={t('sub')} />
        <PostEditor
          post={post}
          campaigns={campaigns}
          accounts={accounts.filter(
            (a) =>
              a.status !== 'disconnected' || post.variants.some((v) => v.socialAccountId === a.id),
          )}
          versions={versions}
          approvals={approvals}
          request={request}
          members={members}
          limits={limits}
          jobs={jobs}
          brandName={brands.find((b) => b.id === post.brandId)?.name ?? ''}
        />
      </>
    );
  } catch (e) {
    if (e instanceof OrgApiError && e.status === 401) redirect('/login');
    if (e instanceof OrgApiError && e.status === 404) notFound();
    return (
      <>
        {head}
        {e instanceof OrgApiError && e.status === 403 ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
}
