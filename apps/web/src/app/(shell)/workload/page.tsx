import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../components/organization/page-state';
import { WorkloadView } from '../../../components/workload/workload-view';
import {
  addDays,
  parseFilters,
  parsePeriod,
  weekStart,
} from '../../../components/workload/workload-logic';
import '../../../components/workload/workload.css';
import { getCapacityApi } from '../../../lib/api/capacity.server';
import { getOrgApi } from '../../../lib/api/org.server';
import { getProjectsApi } from '../../../lib/api/projects.server';
import { hasPermission } from '../../../lib/permissions';
import { getSession } from '../../../lib/session';
import { load } from '../projects/load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('workload');
  return { title: t('title') };
}

type Search = Promise<Record<string, string | string[] | undefined>>;

/**
 * Workload (task 3.10). Managers see the people in their scope, everybody else sees themselves; the API narrows
 * every figure, this page only renders it. The period and filters live in the URL (default: four weeks from this one).
 */
export default async function WorkloadPage({ searchParams }: { searchParams: Search }) {
  const [t, session, sp] = await Promise.all([
    getTranslations('workload'),
    getSession(),
    searchParams,
  ]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, ['workload.read', 'timesheet.log'])) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const filters = parseFilters(sp);
  const manager = hasPermission(session.permissions, 'workload.read');
  const [result, departments, projects] = await Promise.all([
    load(async () => {
      const api = await getCapacityApi();
      const period = parsePeriod(sp);
      if (period.from) return api.workload({ ...period, ...filters });
      const start = weekStart(new Date().toISOString().slice(0, 10));
      return api.workload({ from: start, to: addDays(start, 27), ...filters });
    }),
    // The filters are a convenience: without them the page still works.
    manager && !session.mock
      ? getOrgApi()
          .then((api) => api.listDepartments({ limit: 100 }))
          .then((page) => page.items.map((d) => ({ id: d.id, label: d.name })))
          .catch(() => [])
      : [],
    manager && !session.mock
      ? getProjectsApi()
          .then((api) => api.listProjects({ limit: 100 }))
          .then((page) => page.items.map((p) => ({ id: p.id, label: `${p.code} · ${p.title}` })))
          .catch(() => [])
      : [],
  ]);
  if (result.kind !== 'ok') {
    return (
      <>
        {head}
        {result.kind === 'noAccess' || result.kind === 'notFound' ? <NoAccess /> : <LoadFailed />}
      </>
    );
  }
  return (
    <>
      {head}
      <WorkloadView
        data={result.data}
        filters={filters}
        departments={departments}
        projects={projects}
        canPlan={hasPermission(session.permissions, 'task.update')}
      />
    </>
  );
}
