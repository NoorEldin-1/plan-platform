import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { ProjectsView } from '../../../../components/projects/projects-view';
import '../../../../components/projects/projects.css';
import { getOrgApi } from '../../../../lib/api/org.server';
import { getProjectsApi } from '../../../../lib/api/projects.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('projects');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? '') : (v ?? '');
const STATUSES = ['all', 'draft', 'active', 'on_hold', 'delivered', 'archived'] as const;
type StatusFilter = (typeof STATUSES)[number];

export default async function ProjectsPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('projects'),
    getSession(),
    searchParams,
  ]);
  const head = (actions?: React.ReactNode) => (
    <PageHead title={t('title')} sub={t('sub')} actions={actions} />
  );
  if (!hasPermission(session.permissions, 'project.read')) {
    return (
      <>
        {head()}
        <NoAccess />
      </>
    );
  }
  const status = one(sp.status);
  const filters = {
    q: one(sp.q).slice(0, 120),
    status: (STATUSES as readonly string[]).includes(status) ? status : '',
    ownerMembershipId: one(sp.ownerMembershipId),
    departmentId: one(sp.departmentId),
    cursor: one(sp.cursor),
  };

  const result = await load(async () => {
    const api = await getProjectsApi();
    const org = await getOrgApi();
    const [page, owners, departments] = await Promise.all([
      api.listProjects({
        limit: 25,
        ...(filters.q ? { q: filters.q } : {}),
        ...(filters.status ? { status: filters.status as StatusFilter } : {}),
        ...(filters.ownerMembershipId ? { ownerMembershipId: filters.ownerMembershipId } : {}),
        ...(filters.departmentId ? { departmentId: filters.departmentId } : {}),
        ...(filters.cursor ? { cursor: filters.cursor } : {}),
      }),
      // Filter pickers are a convenience: a viewer without directory access still gets the list.
      org.listMembers({ status: 'active', limit: 100 }).catch(() => ({ items: [] })),
      org.listDepartments({ limit: 100 }).catch(() => ({ items: [] })),
    ]);
    return { page, owners: owners.items, departments: departments.items };
  });

  if (result.kind === 'noAccess') {
    return (
      <>
        {head()}
        <NoAccess />
      </>
    );
  }
  if (result.kind !== 'ok') {
    return (
      <>
        {head()}
        <LoadFailed />
      </>
    );
  }
  const canCreate = hasPermission(session.permissions, 'project.create');
  return (
    <>
      {head(
        canCreate ? (
          <Link href="/projects/new" className="btn btn-dark" data-testid="new-project">
            {t('new')}
          </Link>
        ) : null,
      )}
      <ProjectsView
        projects={result.data.page.items}
        nextCursor={result.data.page.nextCursor}
        filters={filters}
        owners={result.data.owners}
        departments={result.data.departments.map((d) => ({ id: d.id, name: d.name }))}
      />
    </>
  );
}
