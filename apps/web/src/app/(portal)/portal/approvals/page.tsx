import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed } from '../../../../components/organization/page-state';
import { PortalApprovalsView } from '../../../../components/portal/portal-approvals-view';
import { OrgApiError } from '../../../../lib/api/org';
import { getPortalApi } from '../../../../lib/api/portal.server';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('portal.approvals');
  return { title: t('title') };
}

export default async function PortalApprovalsPage() {
  try {
    const api = await getPortalApi();
    const [{ items }, content] = await Promise.all([
      api.listApprovals(),
      api.listContentApprovals(),
    ]);
    return <PortalApprovalsView items={items} contentItems={content.items} />;
  } catch (e) {
    if (e instanceof OrgApiError && e.status === 403) return <PortalApprovalsView items={[]} />;
    return <LoadFailed />;
  }
}
