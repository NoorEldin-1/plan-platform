import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed } from '../../../../../../components/organization/page-state';
import {
  PortalContentDetailView,
  PortalContentNotFound,
} from '../../../../../../components/portal/portal-content-view';
import { OrgApiError } from '../../../../../../lib/api/org';
import { getPortalApi } from '../../../../../../lib/api/portal.server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('portal.content');
  return { title: t('heading') };
}

export default async function PortalContentApprovalPage({
  params,
}: {
  params: Promise<{ requestId: string }>;
}) {
  const { requestId } = await params;
  try {
    const data = await (await getPortalApi()).getContentApproval(requestId);
    return <PortalContentDetailView data={data} />;
  } catch (e) {
    if (
      e instanceof OrgApiError &&
      (e.status === 404 || e.status === 403 || e.code === 'INVALID_ID')
    )
      return <PortalContentNotFound />;
    return <LoadFailed />;
  }
}
