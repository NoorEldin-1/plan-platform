import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import '../../../../components/studio/publishing.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { PublishingNav } from '../../../../components/studio/publishing-nav';
import { StudioInboxView } from '../../../../components/studio/studio-inbox-view';
import { OrgApiError } from '../../../../lib/api/org';
import { getPublishingApi } from '../../../../lib/api/publishing.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioPublishing.inbox');
  return { title: t('title') };
}

export default async function InboxPage() {
  const [t, session] = await Promise.all([getTranslations('studioPublishing.inbox'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'social.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  try {
    const accounts = await (await getPublishingApi()).listAccounts();
    return (
      <>
        {head}
        <PublishingNav />
        <StudioInboxView accounts={accounts.items.filter((a) => a.status !== 'disconnected')} />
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
