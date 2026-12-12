import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { InboxView } from '../../../../components/approvals/inbox-view';
import '../../../../components/approvals/approvals.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getApprovalsApi } from '../../../../lib/api/approvals.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('myWork.approvals');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');

/** The caller's pending approvals: the approvals inbox API, shown inside "My workspace". */
export default async function MyApprovalsPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('myWork.approvals'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'approval.decide'))
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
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
      api.listTemplates({ limit: 100 }).catch(() => ({ items: [] })),
    ]);
    return { page, types: [...new Set(templates.items.map((x) => x.resourceType))].sort() };
  });
  if (result.kind !== 'ok')
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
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
      />
    </>
  );
}
