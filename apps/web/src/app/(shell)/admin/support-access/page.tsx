import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { SupportAccessView } from '../../../../components/security/support-access-view';
import { getSupportAccessApi } from '../../../../lib/api/support-access.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('security');
  return { title: t('supportAccess.title') };
}

/** Support access (task 4.8a): operator requests, owner decisions, active grants. */
export default async function SupportAccessPage() {
  const [t, session] = await Promise.all([getTranslations('security'), getSession()]);
  const head = <PageHead title={t('supportAccess.title')} sub={t('supportAccess.sub')} />;
  // The API requires support_access.manage and is the authority; this only avoids a pointless request.
  if (session.mock || !hasPermission(session.permissions, 'support_access.manage'))
    return (
      <div className="hm-pg">
        {head}
        <NoAccess />
      </div>
    );
  const result = await load(async () => (await getSupportAccessApi()).list());
  if (result.kind !== 'ok')
    return (
      <div className="hm-pg">
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </div>
    );
  return (
    <div className="hm-pg">
      {head}
      <SupportAccessView grants={result.data.grants} maxHours={result.data.maxHours} />
    </div>
  );
}
