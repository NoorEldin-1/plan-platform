import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../../components/organization/page-state';
import { RoleDefaultsView } from '../../../../../components/procedures/role-defaults';
import { getOrgApi } from '../../../../../lib/api/org.server';
import { getProceduresApi } from '../../../../../lib/api/procedures.server';
import { hasPermission } from '../../../../../lib/permissions';
import { getSession } from '../../../../../lib/session';
import { load } from '../../../approvals/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('procedures.roles');
  return { title: t('title') };
}

/** Default person or team for each of the five procedure roles. */
export default async function ProcedureRolesPage() {
  const [t, session] = await Promise.all([getTranslations('procedures.roles'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (session.mock || !hasPermission(session.permissions, 'procedure.read'))
    return (
      <div className="hm-pg">
        {head}
        <NoAccess />
      </div>
    );
  const result = await load(async () => {
    const [roles, members, teams] = await Promise.all([
      getProceduresApi().then((a) => a.getRoleDefaults()),
      getOrgApi()
        .then((a) => a.listMembers({ limit: 100 }))
        .catch(() => ({ items: [] })),
      getOrgApi()
        .then((a) => a.listTeams({ limit: 100 }))
        .catch(() => ({ items: [] })),
    ]);
    return { roles, members: members.items, teams: teams.items };
  });
  if (result.kind !== 'ok')
    return (
      <div className="hm-pg">
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </div>
    );
  return (
    <div className="hm-pg">
      {head}
      <RoleDefaultsView
        roles={result.data.roles}
        members={result.data.members.map((m) => ({ id: m.id, label: m.displayName }))}
        teams={result.data.teams.map((x) => ({ id: x.id, label: x.name }))}
        canManage={hasPermission(session.permissions, 'procedure.manage')}
      />
    </div>
  );
}
