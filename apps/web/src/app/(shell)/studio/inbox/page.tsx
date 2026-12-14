import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import '../../../../components/studio/publishing.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { StudioInboxView } from '../../../../components/studio/studio-inbox-view';
import { OrgApiError } from '../../../../lib/api/org';
import { getPublishingApi } from '../../../../lib/api/publishing.server';
import { type InboxFilter } from '../../../../lib/api/studio-inbox';
import { getStudioInboxApi } from '../../../../lib/api/studio-inbox.server';
import { getAssignableMembers } from '../../../../lib/api/studio.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('studioPublishing.inbox');
  return { title: t('title') };
}

const FILTERS: readonly InboxFilter[] = ['open', 'done', 'all'];

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [t, session, sp] = await Promise.all([
    getTranslations('studioPublishing.inbox'),
    getSession(),
    searchParams,
  ]);
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const status = FILTERS.find((f) => f === one(sp.status)) ?? 'open';
  const accountParam = one(sp.account) ?? '';
  const accountId = /^[0-9a-f-]{36}$/i.test(accountParam) ? accountParam : '';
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
    const accounts = (await (await getPublishingApi()).listAccounts()).items.filter(
      (a) => a.status !== 'disconnected',
    );
    let conversations;
    if (session.featureFlags.includes('studio.inbox')) {
      const inbox = await getStudioInboxApi();
      const [list, sync, members] = await Promise.all([
        inbox.list({ status, ...(accountId ? { accountId } : {}), limit: 30 }),
        inbox.sync(),
        getAssignableMembers().catch(() => []),
      ]);
      conversations = { list, sync, members, status, accountId };
    }
    return (
      <>
        {head}
        <StudioInboxView accounts={accounts} {...(conversations ? { conversations } : {})} />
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
