import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { RequestDetail } from '../../../../../components/approvals/request-detail';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { getApprovalsApi } from '../../../../../lib/api/approvals.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('approvals');
  return { title: t('detail.title') };
}

export default async function RequestPage({ params }: { params: Promise<{ id: string }> }) {
  const [t, session, { id }] = await Promise.all([
    getTranslations('approvals'),
    getSession(),
    params,
  ]);
  const result = await load(async () => {
    const api = await getApprovalsApi();
    const request = await api.getRequest(id);
    // The revision diff compares with the submission just before this one (same resource, lower revision).
    const earlier = request.revisions
      .filter((r) => r.resourceRevision < request.resourceRevision)
      .sort((a, b) => b.resourceRevision - a.resourceRevision)[0];
    const [previous, templates] = await Promise.all([
      earlier ? api.getRequest(earlier.id).catch(() => null) : Promise.resolve(null),
      api.listTemplates({ limit: 100 }).catch(() => ({ items: [] })),
    ]);
    return { request, previous, templates: templates.items };
  });
  const head = <PageHead title={t('detail.title')} sub={t('detail.sub')} />;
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
  return (
    <RequestDetail
      request={result.data.request}
      previous={result.data.previous}
      templates={result.data.templates}
      canSubmit={hasPermission(session.permissions, 'approval.request')}
    />
  );
}
