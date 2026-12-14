import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

export type PlanningTab =
  | 'overview'
  | 'board'
  | 'list'
  | 'calendar'
  | 'timeline'
  | 'sprints'
  | 'backlog'
  | 'risks'
  | 'budget';

/** The task views share their filters through the URL, so their links carry the current query. */
const VIEW_TABS: readonly PlanningTab[] = ['board', 'list', 'calendar'];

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
  const t = await getTranslations('planning.nav');
  const tabs: PlanningTab[] = [
    'overview',
    'board',
    'list',
    'calendar',
    'timeline',
    'sprints',
    'backlog',
    'risks',
  ];
  if (showBudget) tabs.push('budget');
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
