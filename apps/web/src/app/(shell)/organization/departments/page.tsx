import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { DepartmentsView } from '../../../../components/organization/departments-view';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getOrgApi } from '../../../../lib/api/org.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('org.departments');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');

export default async function DepartmentsPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('org.departments'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, ['department.manage', 'member.read'])) {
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
    const [page, all, managers] = await Promise.all([
      api.listDepartments({ limit: 24, ...(q ? { q } : {}), ...(cursor ? { cursor } : {}) }),
      api.listDepartments({ limit: 100 }),
      api
        .listMembers({ status: 'active', limit: 100 })
        .catch(() => ({ items: [], nextCursor: null })),
    ]);
    return { page, all, managers };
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
      <DepartmentsView
        departments={result.data.page.items}
        allDepartments={result.data.all.items}
        nextCursor={result.data.page.nextCursor}
        cursor={cursor}
        q={q}
        managers={result.data.managers.items}
      />
    </>
  );
}
