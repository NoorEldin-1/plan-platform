import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { InboxView } from '../../../../components/approvals/inbox-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getApprovalsApi } from '../../../../lib/api/approvals.server';
import { getContentApprovalsApi } from '../../../../lib/api/content-approvals.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('approvals');
  return { title: t('inbox.title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');

export default async function InboxPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('approvals'),
    getSession(),
    searchParams,
  ]);
  // Without the decide permission there is no inbox: land on the person's own requests instead of an error.
  if (!hasPermission(session.permissions, 'approval.decide')) redirect('/approvals/mine');
  const head = <PageHead title={t('inbox.title')} sub={t('inbox.sub')} />;
  const filters = {
    overdue: one(sp.overdue) === 'true',
    resourceType: one(sp.resourceType).slice(0, 100),
    cursor: one(sp.cursor),
  };
  const result = await load(async () => {
    const api = await getApprovalsApi();
    const [page, templates] = await Promise.all([
      api.inbox({
        limit: 25,
        ...(filters.overdue ? { overdue: true } : {}),
        ...(filters.resourceType ? { resourceType: filters.resourceType } : {}),
        ...(filters.cursor ? { cursor: filters.cursor } : {}),
      }),
      // The type filter is a convenience: a failure there must not take the inbox down.
      api.listTemplates({ limit: 100 }).catch(() => ({ items: [] })),
    ]);
    // Content entries are described (title, version, channels) and link to the exact-version preview. A failure
    // there leaves them as plain entries: the inbox itself must not go down.
    const contentIds = [
      ...new Set(
        page.items
          .filter((i) => i.request.resourceType === 'content_post')
          .map((i) => i.request.id),
      ),
    ];
    const summaries = await (await getContentApprovalsApi()).summaries(contentIds).catch(() => []);
    return {
      page,
      summaries,
      types: [...new Set(templates.items.map((x) => x.resourceType))].sort(),
    };
  });
  if (result.kind === 'noAccess')
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  return (
    <>
      {head}
      <InboxView
        items={result.data.page.items}
        nextCursor={result.data.page.nextCursor}
        filters={filters}
        resourceTypes={result.data.types}
        contentSummaries={result.data.summaries}
      />
    </>
  );
}
