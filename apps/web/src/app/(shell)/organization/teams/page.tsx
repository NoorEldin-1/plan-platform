import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { TeamsView } from '../../../../components/organization/teams-view';
import { getOrgApi } from '../../../../lib/api/org.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.teams');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');

export default async function TeamsPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('org.teams'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, ['team.manage', 'member.read'])) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const q = one(sp.q).slice(0, 120);
  const cursor = one(sp.cursor);
  const result = await load(async () => {
    const api = await getOrgApi();
    const [page, departments] = await Promise.all([
      api.listTeams({ limit: 24, ...(q ? { q } : {}), ...(cursor ? { cursor } : {}) }),
      api.listDepartments({ limit: 100 }).catch(() => ({ items: [], nextCursor: null })),
    ]);
    return { page, departments };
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
      <TeamsView
        teams={result.data.page.items}
        nextCursor={result.data.page.nextCursor}
        cursor={cursor}
        q={q}
        departments={result.data.departments.items.map((d) => ({ id: d.id, name: d.name }))}
      />
    </>
  );
}
