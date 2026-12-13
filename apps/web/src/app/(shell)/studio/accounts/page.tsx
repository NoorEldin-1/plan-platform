import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AccountsView } from '../../../../components/studio/accounts-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { OrgApiError } from '../../../../lib/api/org';
import { getStudioApi, getStudioSocialApi } from '../../../../lib/api/studio.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioHub.accounts');
  return { title: t('title') };
}

export default async function AccountsPage() {
  const [t, session] = await Promise.all([getTranslations('studioHub.accounts'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'studio.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  try {
    const social = await getStudioSocialApi();
    const [providers, accounts, brands] = await Promise.all([
      social.listProviders(),
      social.listAccounts(),
      getStudioApi().then((a) => a.listBrands({ status: 'all' })),
    ]);
    return (
      <>
        {head}
        <AccountsView
          providers={providers}
          accounts={accounts}
          brands={brands.items.map((b) => ({
            id: b.id,
            name: b.name,
            archived: b.status === 'archived',
          }))}
        />
      </>
    );
  } catch (e) {
    return (
      <>
        {head}
        {e instanceof OrgApiError && e.status === 403 ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
}
