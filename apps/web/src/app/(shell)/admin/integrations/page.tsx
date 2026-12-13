import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AdminTabs } from '../../../../components/admin/admin-tabs';
import { IntegrationsView } from '../../../../components/admin/integrations-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getAdminApi } from '../../../../lib/api/admin.server';
import { getStudioSocialApi } from '../../../../lib/api/studio.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('adminIntegrations');
  return { title: t('title') };
}

export default async function AdminIntegrationsPage() {
  const [t, session] = await Promise.all([getTranslations('adminIntegrations'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'integration.manage'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const status = await load(async () => (await getAdminApi()).getIntegrations());
  if (status.kind !== 'ok')
    return (
      <>
        {head}
        <AdminTabs />
        {status.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  const automationOn = status.data.features.automation === true;
  // The parts behind other permissions or features degrade to a note instead of failing the page.
  const [hooks, destinations, providers, accounts] = await Promise.all([
    automationOn ? load(async () => (await getAdminApi()).listHooks()) : null,
    automationOn ? load(async () => (await getAdminApi()).listDestinations()) : null,
    load(async () => (await getStudioSocialApi()).listProviders()),
    load(async () => (await getStudioSocialApi()).listAccounts()),
  ]);
  const ok = <T,>(r: { kind: string; data?: T } | null): T | null =>
    r && r.kind === 'ok' ? (r.data as T) : null;
  return (
    <div className="hm-pg mw-area">
      {head}
      <AdminTabs />
      <IntegrationsView
        data={{
          items: status.data.items,
          automationOn,
          hooks: ok(hooks),
          destinations: ok(destinations),
          providers: ok(providers),
          accounts: ok(accounts),
        }}
      />
    </div>
  );
}
