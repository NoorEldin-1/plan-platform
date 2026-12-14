import { getLocale, getTranslations } from 'next-intl/server';
import { LoadFailed, NoAccess } from '../organization/page-state';
import { ProjectNotFound } from '../planning/project-not-found';
import { ProjectSubnav } from '../planning/project-subnav';
import '../planning/planning.css';
import '../projects/projects.css';
import './project-views.css';
import { Icon } from '@plan/ui';
import { load } from '../../app/(shell)/projects/load';
import { getProjectsApi } from '../../lib/api/projects.server';
import { getSavedViewsApi } from '../../lib/api/saved-views.server';
import type { ViewKind } from '../../lib/api/saved-views';
import { getTasksApi } from '../../lib/api/tasks.server';
import type { TaskSummary } from '../../lib/api/tasks';
import { hasPermission } from '../../lib/permissions';
import { getSession } from '../../lib/session';
import { NewTaskButton } from '../tasks/new-task-modal';
import { BoardView } from './board-view';
import { CalendarView } from './calendar-view';
import { ListView } from './list-view';
import {
  allLabels,
  applyFilters,
  monthKey,
  monthOfDay,
  parseFilters,
  parseGroup,
  parseMonth,
  toQuery,
} from './view-logic';
import { ViewToolbar } from './view-toolbar';

/**
 * Pages are as large as the API allows (500), so a normal project is ONE request and the 2 000-task ceiling is four
 * sequential ones (it used to be twenty pages of 100 on every navigation and every refresh). Cursors are opaque, so
 * the pages cannot be fetched in parallel; the truncation banner covers anything beyond the ceiling.
 */
const PAGE = 500;
const MAX_PAGES = 4;

async function loadAllTasks(
  projectId: string,
): Promise<{ tasks: TaskSummary[]; truncated: boolean }> {
  const api = await getTasksApi();
  const tasks: TaskSummary[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await api.listTasks(projectId, { limit: PAGE, ...(cursor ? { cursor } : {}) });
    tasks.push(...page.items);
    if (!page.nextCursor) return { tasks, truncated: false };
    cursor = page.nextCursor;
  }
  return { tasks, truncated: true };
}

type Search = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string | null =>
  (Array.isArray(v) ? v[0] : v) ?? null;

/**
 * Shared server page of the board, list and calendar routes: loads the project's tasks once, applies the filters
 * the URL carries and hands the result to the matching view. Read-only data, so a page failure never loses work.
 */
export async function ProjectViewPage({
  kind,
  params,
  searchParams,
}: {
  kind: ViewKind;
  params: Promise<{ id: string }>;
  searchParams: Promise<Search>;
}) {
  const [session, { id }, raw, locale, t] = await Promise.all([
    getSession(),
    params,
    searchParams,
    getLocale(),
    getTranslations('projectViews'),
  ]);
  if (!hasPermission(session.permissions, 'task.read')) return <NoAccess />;

  const result = await load(async () => {
    const [project, all, saved] = await Promise.all([
      (await getProjectsApi()).getProject(id),
      loadAllTasks(id),
      (await getSavedViewsApi()).list(id).catch(() => ({ items: [] })),
    ]);
    return { project, ...all, saved: saved.items };
  });
  if (result.kind === 'noAccess') return <NoAccess />;
  if (result.kind === 'notFound') return <ProjectNotFound />;
  if (result.kind !== 'ok') return <LoadFailed />;
  const { project, tasks: all, truncated, saved } = result.data;

  const params2 = { get: (k: string) => first(raw[k]) };
  const filters = parseFilters(params2);
  const group = parseGroup(params2);
  const today = new Date().toISOString().slice(0, 10);
  const month = parseMonth(first(raw.month), monthOfDay(today));
  const me = project.members.find((m) => m.userId === session.user.id)?.membershipId ?? null;
  const tasks = applyFilters(all, filters, { me, today });

  const members = project.members.map((m) => ({
    membershipId: m.membershipId,
    displayName: m.displayName,
  }));
  if (!members.some((m) => m.membershipId === project.owner.membershipId)) {
    members.unshift({
      membershipId: project.owner.membershipId,
      displayName: project.owner.displayName,
    });
  }
  const projectTitle = locale === 'ar' && project.titleAr ? project.titleAr : project.title;
  const extra = {
    ...(kind === 'list' && group !== 'status' ? { group } : {}),
    ...(kind === 'calendar' ? { month: monthKey(month) } : {}),
  };
  const canCreate = hasPermission(session.permissions, 'task.create') && !project.readOnly;
  const canBulk =
    hasPermission(session.permissions, ['task.update', 'task.assign', 'task.transition']) &&
    !project.readOnly;
  const canShare = project.capabilities.update && !project.readOnly;

  return (
    <>
      <ProjectSubnav
        projectId={id}
        current={kind}
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
        query={toQuery(filters)}
      />
      <div data-testid={`project-${kind}`}>
        <div className="page-head">
          <div>
            <h1>{t(`kinds.${kind}`)}</h1>
            <p className="muted">
              <span className="mono">{project.code}</span> · {projectTitle} · {t(`sub.${kind}`)}
            </p>
          </div>
          {canCreate ? <NewTaskButton projectId={id} /> : null}
        </div>
        {project.readOnly ? (
          <div className="pj-override pj-ro" role="status" data-testid="readonly-banner">
            <Icon name="lock" size={16} />
            <span>
              <b>{t('readOnlyTitle')}</b> {t('readOnlyText')}
            </span>
          </div>
        ) : null}
        {truncated ? (
          <div className="pj-override" role="status" data-testid="truncated-banner">
            <Icon name="alert" size={16} />
            <span>{t('truncated', { count: all.length })}</span>
          </div>
        ) : null}
        <ViewToolbar
          projectId={id}
          kind={kind}
          filters={filters}
          extra={extra}
          labels={allLabels(all)}
          members={members}
          savedViews={saved}
          canShare={canShare}
          shown={tasks.length}
          total={all.length}
        />
        {kind === 'board' ? (
          <BoardView
            tasks={tasks}
            today={today}
            projectId={id}
            totalCount={all.length}
            canCreate={canCreate}
          />
        ) : null}
        {kind === 'list' ? (
          <ListView
            tasks={tasks}
            today={today}
            group={group}
            filters={filters}
            projectId={id}
            totalCount={all.length}
            canCreate={canCreate}
            members={members}
            canBulk={canBulk}
          />
        ) : null}
        {kind === 'calendar' ? (
          <CalendarView tasks={tasks} today={today} month={month} filters={filters} />
        ) : null}
      </div>
    </>
  );
}
