import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { RolesView } from '../../../../components/organization/roles-view';
import { getOrgApi } from '../../../../lib/api/org.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.roles');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function RolesPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('org.roles'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, ['role.manage', 'role.grant', 'member.read'])) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const selected = Array.isArray(sp.role) ? (sp.role[0] ?? '') : (sp.role ?? '');
  const result = await load(async () => {
    const api = await getOrgApi();
    const [roles, catalog] = await Promise.all([
      api.listRoles(),
      api.listPermissions().catch(() => []),
    ]);
    return { roles, catalog };
  });
  if (result.kind !== 'ok') {
    return (
      <>
        {head}
        {result.kind === 'noAccess' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
  return (
    <>
      {head}
      <RolesView roles={result.data.roles} catalog={result.data.catalog} selectedId={selected} />
    </>
  );
}
