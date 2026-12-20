import Link from 'next/link';
import { cache } from 'react';
import { getTranslations } from 'next-intl/server';
import { getProjectsApi } from '../../lib/api/projects.server';
import { hasPermission } from '../../lib/permissions';
import { getSession } from '../../lib/session';

export type PlanningTab =
  | 'overview'
  | 'procedure'
  | 'profile'
  | 'board'
  | 'list'
  | 'calendar'
  | 'timeline'
  | 'sprints'
  | 'backlog'
  | 'risks'
  | 'budget'
  | 'files'
  | 'settings';

/** The task views share their filters through the URL, so their links carry the current query. */
const VIEW_TABS: readonly PlanningTab[] = ['board', 'list', 'calendar'];

/** Whether the project follows a delivery procedure (one read per request, shared by every caller). */
const followsProcedure = cache(async (projectId: string): Promise<boolean> => {
  try {
    return (await (await getProjectsApi()).getProject(projectId)).procedure !== null;
  } catch {
    return false;
  }
});

/** Project sub-navigation (reference `SUBS`): the planning pages of one project. Server component. */
export async function ProjectSubnav({
  projectId,
  current,
  showBudget,
  query,
}: {
  projectId: string;
  current: PlanningTab;
  showBudget: boolean;
  /** Current filter query (no leading `?`), kept when moving between board, list and calendar. */
  query?: string;
}) {
  const [t, session] = await Promise.all([getTranslations('planning.nav'), getSession()]);
  const tabs: PlanningTab[] = ['overview'];
  if (hasPermission(session.permissions, 'procedure.read') && !session.mock) {
    if (await followsProcedure(projectId)) tabs.push('procedure');
    // Environments and test accounts belong to every project; the sections fill in from procedure stages.
    tabs.push('profile');
  }
  tabs.push('board', 'list', 'calendar', 'timeline', 'sprints', 'backlog', 'risks');
  if (showBudget) tabs.push('budget');
  // Files follow the project's file permission; Settings are for the people who manage the project's work.
  if (hasPermission(session.permissions, 'file.read')) tabs.push('files');
  if (hasPermission(session.permissions, ['project.update', 'task.create'])) tabs.push('settings');
  const base = `/projects/${encodeURIComponent(projectId)}`;
  return (
    <nav className="subnav" aria-label={t('label')} data-testid="project-subnav">
      {tabs.map((tab) => (
        <Link
          key={tab}
          className="chip"
          href={`${base}/${tab}${query && VIEW_TABS.includes(tab) ? `?${query}` : ''}`}
          aria-current={tab === current ? 'page' : undefined}
          data-testid={`subnav-${tab}`}
        >
          {t(tab)}
        </Link>
      ))}
    </nav>
  );
}
