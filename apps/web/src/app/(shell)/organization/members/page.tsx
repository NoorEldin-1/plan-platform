import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { InviteMemberButton } from '../../../../components/invitations/invite-member-button';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { MembersView } from '../../../../components/organization/members-view';
import { getOrgApi } from '../../../../lib/api/org.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.members');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');

export default async function MembersPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('org.members'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, ['member.read', 'org.manage'])) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }

  const filters = {
    q: one(sp.q).slice(0, 120),
    status: ['active', 'suspended'].includes(one(sp.status)) ? one(sp.status) : '',
    departmentId: one(sp.department),
    cursor: one(sp.cursor),
  };

  const result = await load(async () => {
    const api = await getOrgApi();
    const status = filters.status ? { status: filters.status as 'active' | 'suspended' } : {};
    const [page, org, suspended, candidates, departments, roles, policy] = await Promise.all([
      api.listMembers({
        limit: 25,
        ...(filters.q ? { q: filters.q } : {}),
        ...status,
        ...(filters.departmentId ? { departmentId: filters.departmentId } : {}),
        ...(filters.cursor ? { cursor: filters.cursor } : {}),
      }),
      api.getOrganization(session.organization.id),
      api.listMembers({ status: 'suspended', limit: 100 }),
      api.listMembers({ status: 'active', limit: 100 }),
      api.listDepartments({ limit: 100 }),
      api.listRoles(),
      // Without `member.invite` the policy is not readable, and the invite button is hidden anyway.
      api.invitationPolicy(session.organization.id).catch(() => ({ allowGuestInvites: true })),
    ]);
    return { page, org, suspended, candidates, departments, roles, policy };
  });

  if (result.kind === 'noAccess') {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  if (result.kind === 'error') {
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  }
  const { page, org, suspended, candidates, departments, roles, policy } = result.data;
  const departmentTargets = departments.items.map((d) => ({ id: d.id, name: d.name }));
  return (
    <>
      <PageHead
        title={t('title')}
        sub={t('sub')}
        actions={
          <InviteMemberButton
            roles={roles}
            departments={departmentTargets}
            allowGuests={policy.allowGuestInvites}
          />
        }
      />
      <MembersView
        members={page.items}
        nextCursor={page.nextCursor}
        filters={filters}
        departments={departmentTargets}
        roles={roles}
        candidates={candidates.items}
        activeCount={org.memberCount}
        suspendedCount={suspended.items.length}
        currentUserId={session.user.id}
      />
    </>
  );
}
