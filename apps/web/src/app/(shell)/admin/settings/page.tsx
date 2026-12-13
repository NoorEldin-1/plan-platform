import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AdminTabs } from '../../../../components/admin/admin-tabs';
import {
  AiPolicyCard,
  FeatureFlagsCard,
  OrgSettingsCard,
} from '../../../../components/admin/settings-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getAdminApi } from '../../../../lib/api/admin.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('adminSettings');
  return { title: t('title') };
}

export default async function AdminSettingsPage() {
  const [t, session] = await Promise.all([getTranslations('adminSettings'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  const canSettings = hasPermission(session.permissions, 'settings.manage');
  const canAi = hasPermission(session.permissions, 'ai.manage_policy');
  // The API is the authority; this only avoids pointless requests and shows the no-access state.
  if (!canSettings && !canAi)
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  const [settings, flags, policy, usage] = await Promise.all([
    canSettings ? load(async () => (await getAdminApi()).getSettings()) : null,
    canSettings ? load(async () => (await getAdminApi()).getFlags()) : null,
    canAi ? load(async () => (await getAdminApi()).getAiPolicy()) : null,
    canAi ? load(async () => (await getAdminApi()).getAiUsage()) : null,
  ]);
  const failed = [settings, flags, policy].some((r) => r !== null && r.kind !== 'ok');
  if (failed)
    return (
      <>
        {head}
        <AdminTabs />
        <LoadFailed />
      </>
    );
  return (
    <div className="hm-pg mw-area">
      {head}
      <AdminTabs />
      <div className="col" style={{ gap: 16 }}>
        {settings?.kind === 'ok' ? <OrgSettingsCard settings={settings.data} /> : null}
        {flags?.kind === 'ok' ? <FeatureFlagsCard flags={flags.data.flags} /> : null}
        {policy?.kind === 'ok' ? (
          <AiPolicyCard state={policy.data} usage={usage?.kind === 'ok' ? usage.data : null} />
        ) : null}
      </div>
    </div>
  );
}
