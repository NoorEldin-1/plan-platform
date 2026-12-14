import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import '../../../components/approvals/approvals.css';
import '../../../components/executive/executive.css';
import '../../../components/my-work/my-work.css';
import {
  ExecutiveDashboardView,
  FilterBar,
} from '../../../components/executive/executive-dashboard';
import { parseFilters } from '../../../components/executive/executive-logic';
import { EmployeeHome, ManagerHome, type HomeData } from '../../../components/home/home-views';
import { PageHead } from '../../../components/organization/page-state';
import { getApprovalsApi } from '../../../lib/api/approvals.server';
import { getExecutiveApi } from '../../../lib/api/executive.server';
import type { MyTasksPage } from '../../../lib/api/my-work';
import { getMyWorkApi } from '../../../lib/api/my-work.server';
import { getOrgApi } from '../../../lib/api/org.server';
import { getProjectsApi } from '../../../lib/api/projects.server';
import { getTimeApi } from '../../../lib/api/time.server';
import { hasPermission } from '../../../lib/permissions';
import { getSession } from '../../../lib/session';
import { load } from '../approvals/load';

type Search = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dashboard');
  return { title: t('title') };
}

/**
 * Role-aware home (reference `/dashboard`): executives get the portfolio overview, owners and project managers the
 * workspace overview, everyone else their own day. Everything comes from APIs that apply the caller's permissions,
 * and a block the person may not use is not shown at all.
 */
export default async function DashboardPage({ searchParams }: { searchParams: Search }) {
  const [t, locale, session, sp] = await Promise.all([
    getTranslations('home'),
    getLocale(),
    getSession(),
    searchParams,
  ]);
  const can = (key: string) => hasPermission(session.permissions, key);
  const name = session.user.name.split(' ')[0] ?? '';

  if (session.role === 'executive' && can('report.read')) {
    const filters = parseFilters(sp);
    const [result, departments, projects] = await Promise.all([
      load(async () => (await getExecutiveApi()).get(filters)),
      load(async () => (await getOrgApi()).listDepartments({ limit: 100 })),
      load(async () => (await getProjectsApi()).listProjects({ limit: 100, status: 'all' })),
    ]);
    const ar = locale === 'ar';
    return (
      <div className="hm-pg hm-exec" data-testid="home-executive">
        <PageHead title={t('exec.title')} sub={t('exec.sub', { name })} />
        {result.kind === 'ok' ? (
          <>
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
              basePath="/dashboard"
            />
            <ExecutiveDashboardView data={result.data} filters={filters} locale={locale} />
          </>
        ) : (
          <p className="hint" role="status" data-testid="home-load-failed">
            {t('loadFailed')}
          </p>
        )}
      </div>
    );
  }

  const canTasks = can('task.read');
  const canApprove = can('approval.decide');
  const canTimer = can('timesheet.log');
  const manager = session.role === 'owner' || session.role === 'manager';

  const [tasksResult, approvalsResult, timerResult, projectsResult, execResult, orgResult] =
    await Promise.all([
      canTasks
        ? load<MyTasksPage>(async () =>
            (await getMyWorkApi()).myTasks({ view: 'open', limit: 200 }),
          )
        : null,
      canApprove ? load(async () => (await getApprovalsApi()).inbox({ limit: 50 })) : null,
      canTimer && !manager ? load(async () => (await getTimeApi()).current()) : null,
      manager && can('project.read')
        ? load(async () => (await getProjectsApi()).listProjects({ limit: 100 }))
        : null,
      manager && can('report.read')
        ? load(async () => (await getExecutiveApi()).get(parseFilters({})))
        : null,
      // "Today" is the organization's calendar day (any active member may read its profile).
      load(async () => (await getOrgApi()).getOrganization(session.organization.id)),
    ]);

  const data: HomeData = {
    tasks: tasksResult?.kind === 'ok' ? tasksResult.data.items : [],
    approvals: approvalsResult?.kind === 'ok' ? approvalsResult.data.items : [],
    timer: timerResult?.kind === 'ok' ? timerResult.data.entry : null,
    failed: [tasksResult, approvalsResult, timerResult, projectsResult].some(
      (r) => r?.kind === 'error',
    ),
    canTasks,
    canApprove,
    canTimer,
    name,
    timeZone: orgResult.kind === 'ok' ? orgResult.data.timeZone : undefined,
  };

  if (manager) {
    return (
      <ManagerHome
        data={data}
        projects={projectsResult?.kind === 'ok' ? projectsResult.data.items : []}
        exec={execResult?.kind === 'ok' ? execResult.data : null}
        canCreateProject={can('project.create')}
      />
    );
  }
  return <EmployeeHome data={data} />;
}
