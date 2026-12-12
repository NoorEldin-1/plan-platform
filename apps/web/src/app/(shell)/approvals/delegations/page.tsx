import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DelegationsView } from '../../../../components/approvals/delegations-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getApprovalsApi } from '../../../../lib/api/approvals.server';
import { getOrgApi } from '../../../../lib/api/org.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('approvals');
  return { title: t('delegations.title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');

export default async function DelegationsPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('approvals'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('delegations.title')} sub={t('delegations.sub')} />;
  const canManage = hasPermission(session.permissions, 'approval.manage_templates');
  const canCreate = hasPermission(session.permissions, [
    'approval.delegate',
    'approval.manage_templates',
  ]);
  const scope = canManage && one(sp.scope) === 'all' ? 'all' : 'mine';
  const activeOnly = one(sp.active) === 'true';
  const result = await load(async () => {
    const api = await getApprovalsApi();
    const org = await getOrgApi();
    const [page, members] = await Promise.all([
      api.listDelegations({ scope, limit: 100, ...(activeOnly ? { activeOnly: true } : {}) }),
      // Names are a convenience: without directory access the ids are shown shortened.
      org.listMembers({ status: 'active', limit: 100 }).catch(() => ({ items: [] })),
    ]);
    return { page, members: members.items };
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
      <DelegationsView
        items={result.data.page.items}
        members={result.data.members.map((m) => ({ value: m.id, label: m.displayName }))}
        canCreate={canCreate}
        canManage={canManage}
        scope={scope}
        activeOnly={activeOnly}
      />
    </>
  );
}
