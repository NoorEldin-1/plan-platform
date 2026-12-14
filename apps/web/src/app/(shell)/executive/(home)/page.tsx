import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import {
  ExecutiveDashboardView,
  FilterBar,
} from '../../../../components/executive/executive-dashboard';
import { parseFilters } from '../../../../components/executive/executive-logic';
import '../../../../components/executive/executive.css';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { getExecutiveApi } from '../../../../lib/api/executive.server';
import { getOrgApi } from '../../../../lib/api/org.server';
import { getProjectsApi } from '../../../../lib/api/projects.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('executive');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;

/**
 * Executive dashboard (task 2.13). Own route: `/dashboard` is the employee home (2.12). Every figure comes from
 * `GET /dashboards/executive`, which only counts records the caller may report on; the filters live in the URL.
 */
export default async function ExecutivePage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp, locale] = await Promise.all([
    getTranslations('executive'),
    getSession(),
    searchParams,
    getLocale(),
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, 'report.read')) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const filters = parseFilters(sp);
  const [result, departments, projects] = await Promise.all([
    load(async () => (await getExecutiveApi()).get(filters)),
    load(async () => (await getOrgApi()).listDepartments({ limit: 100 })),
    load(async () => (await getProjectsApi()).listProjects({ limit: 100, status: 'all' })),
  ]);
  if (result.kind === 'noAccess' || result.kind === 'notFound') {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  if (result.kind !== 'ok') {
    return (
      <>
        {head}
        <LoadFailed />
      </>
    );
  }
  const ar = locale === 'ar';
  return (
    <>
      {head}
      <FilterBar
        filters={filters}
        today={result.data.today}
        departments={
          departments.kind === 'ok'
            ? departments.data.items.map((d) => ({ id: d.id, name: d.name }))
            : []
        }
        projects={
          projects.kind === 'ok'
            ? projects.data.items.map((p) => ({
                id: p.id,
                label: `${p.code} · ${ar && p.titleAr ? p.titleAr : p.title}`,
              }))
            : []
        }
        generatedAt={result.data.generatedAt}
        timeZone={result.data.timeZone}
        locale={locale}
      />
      <ExecutiveDashboardView data={result.data} filters={filters} locale={locale} />
    </>
  );
}
