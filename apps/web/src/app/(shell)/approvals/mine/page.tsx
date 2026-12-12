import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MineView } from '../../../../components/approvals/mine-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import type { RequestStatus } from '../../../../lib/api/approvals';
import { getApprovalsApi } from '../../../../lib/api/approvals.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('approvals');
  return { title: t('mine.title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
const STATUSES = [
  'pending',
  'approved',
  'rejected',
  'changes_requested',
  'cancelled',
  'superseded',
];

export default async function MinePage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('approvals'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('mine.title')} sub={t('mine.sub')} />;
  const status = STATUSES.includes(one(sp.status)) ? one(sp.status) : '';
  const cursor = one(sp.cursor);
  const result = await load(async () => {
    const api = await getApprovalsApi();
    const [page, templates] = await Promise.all([
      api.listRequests({
        scope: 'mine',
        limit: 25,
        ...(status ? { status: status as RequestStatus } : {}),
        ...(cursor ? { cursor } : {}),
      }),
      api.listTemplates({ limit: 100 }).catch(() => ({ items: [] })),
    ]);
    return { page, templates: templates.items };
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
      <MineView
        items={result.data.page.items}
        nextCursor={result.data.page.nextCursor}
        status={status}
        templates={result.data.templates}
        canSubmit={hasPermission(session.permissions, 'approval.request')}
      />
    </>
  );
}
