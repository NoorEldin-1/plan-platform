import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess, PageHead } from '../../../../components/organization/page-state';
import { PeopleCapacityView } from '../../../../components/workload/people-capacity-view';
import { SchedulesView } from '../../../../components/workload/schedules-view';
import '../../../../components/workload/workload.css';
import { getCapacityApi } from '../../../../lib/api/capacity.server';
import { getOrgApi } from '../../../../lib/api/org.server';
import { getProjectsApi } from '../../../../lib/api/projects.server';
import { hasPermission } from '../../../../lib/permissions';
import { getSession } from '../../../../lib/session';
import { load } from '../load';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('schedules');
  return { title: t('title') };
}

/** Work schedules and holidays (task 3.10): the working time every capacity figure is computed from. */
export default async function SchedulesPage() {
  const [t, session] = await Promise.all([getTranslations('schedules'), getSession()]);
  const head = <PageHead title={t('title')} sub={t('sub')} />;
  if (!hasPermission(session.permissions, ['workload.read', 'workload.manage', 'timesheet.log'])) {
    return (
      <>
        {head}
        <NoAccess />
      </>
    );
  }
  const canManage = hasPermission(session.permissions, 'workload.manage');
  const result = await load(async () => {
    const api = await getCapacityApi();
    const [schedules, holidays, assignments, leave, allocations] = await Promise.all([
      api.listSchedules(),
      api.listHolidays(),
      api.listAssignments(),
      api.listLeave(),
      api.listAllocations(),
    ]);
    // People and projects only feed the pickers; a caller who may not list them still gets the rest.
    const [members, projects] = await Promise.all([
      getOrgApi()
        .then((o) => o.listMembers({ limit: 100 }))
        .then((p) => p.items)
        .catch(() => []),
      getProjectsApi()
        .then((p) => p.listProjects({ limit: 100, status: 'all' }))
        .then((p) => p.items)
        .catch(() => []),
    ]);
    return {
      schedules: schedules.items,
      holidays: holidays.items,
      assignments: assignments.items,
      leave: leave.items,
      allocations: allocations.items,
      members,
      projects,
    };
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
      <SchedulesView
        schedules={result.data.schedules}
        holidays={result.data.holidays}
        canManage={canManage}
      />
      <PeopleCapacityView
        people={result.data.members.map((m) => ({ id: m.id, name: m.displayName }))}
        projects={result.data.projects.map((p) => ({ id: p.id, label: `${p.code} ${p.title}` }))}
        schedules={result.data.schedules}
        assignments={result.data.assignments}
        leave={result.data.leave}
        allocations={result.data.allocations}
        canManage={canManage}
        canDecide={hasPermission(session.permissions, 'approval.decide')}
        selfId={result.data.members.find((m) => m.userId === session.user.id)?.id ?? null}
      />
    </>
  );
}
