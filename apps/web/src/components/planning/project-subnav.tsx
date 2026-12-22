import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { hasPermission } from '../../lib/permissions';
import { getSession } from '../../lib/session';

export type PlanningTab =
  | 'overview'
  | 'work'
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

/** Board, list, backlog and calendar are views of the one Work tab. */
const WORK_VIEWS: readonly PlanningTab[] = ['board', 'list', 'calendar', 'backlog'];

/** Project sub-navigation (reference `SUBS`): the planning pages of one project. Server component. */
export async function ProjectSubnav({
  projectId,
  current,
  showBudget,
}: {
  projectId: string;
  current: PlanningTab;
  showBudget: boolean;
}) {
  const [t, session] = await Promise.all([getTranslations('planning.nav'), getSession()]);
  const active = WORK_VIEWS.includes(current) ? 'work' : current;
  const tabs: PlanningTab[] = ['overview'];
  if (hasPermission(session.permissions, 'task.read')) tabs.push('work');
  tabs.push('timeline', 'sprints', 'risks');
  if (showBudget) tabs.push('budget');
  // Files follow the project's file permission; Settings are for the people who manage the project's work.
  if (hasPermission(session.permissions, 'file.read')) tabs.push('files');
  if (hasPermission(session.permissions, 'procedure.read') && !session.mock) tabs.push('profile');
  if (hasPermission(session.permissions, ['project.update', 'task.create', 'client.manage_access']))
    tabs.push('settings');
  const base = `/projects/${encodeURIComponent(projectId)}`;
  return (
    <nav className="subnav" aria-label={t('label')} data-testid="project-subnav">
      {tabs.map((tab) => (
        <Link
          key={tab}
          className="chip"
          href={`${base}/${tab === 'work' ? 'board' : tab}`}
          aria-current={tab === active ? 'page' : undefined}
          data-testid={`subnav-${tab}`}
        >
          {t(tab)}
        </Link>
      ))}
    </nav>
  );
}
