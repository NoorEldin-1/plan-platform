import Link from 'next/link';
import type { ReactNode } from 'react';
import { getLocale, getTranslations } from 'next-intl/server';
import { getProceduresApi } from '../../lib/api/procedures.server';
import type { ProjectDetail } from '../../lib/api/projects';
import type { ViewFilters } from '../../lib/api/saved-views';
import type { TaskSummary } from '../../lib/api/tasks';
import { hasPermission } from '../../lib/permissions';
import { getSession } from '../../lib/session';
import '../planning/planning.css';
import { ProjectSubnav } from '../planning/project-subnav';
import '../procedures/procedures.css';
import { toQuery } from '../project-views/view-logic';
import './work.css';
import { WorkLayout, type WorkView } from './work-layout';
import { countByStage } from './work-logic';

const VIEWS: readonly WorkView[] = ['board', 'list', 'backlog', 'calendar'];

/** Everything around a task view on the Work page: the project tabs, the title, the view switch and the stages. */
export async function WorkFrame({
  project,
  view,
  filters,
  tasks,
  action,
  children,
}: {
  project: ProjectDetail;
  view: WorkView;
  filters: ViewFilters;
  /** Every task of the project before any filter; the stage counts come from it. */
  tasks: readonly TaskSummary[];
  action?: ReactNode;
  children: ReactNode;
}) {
  const [session, locale, t, tn] = await Promise.all([
    getSession(),
    getLocale(),
    getTranslations('work'),
    getTranslations('planning.nav'),
  ]);
  const procedure =
    project.procedure && !session.mock && hasPermission(session.permissions, 'procedure.read')
      ? await getProceduresApi()
          .then((api) => api.getProjectProcedure(project.id))
          .catch(() => null)
      : null;
  const base = `/projects/${encodeURIComponent(project.id)}`;
  const query = toQuery(filters);
  const body = (
    <>
      <nav className="wk-views" aria-label={t('views')} data-testid="work-views">
        {VIEWS.map((v) => (
          <Link
            key={v}
            href={`${base}/${v}${query ? `?${query}` : ''}`}
            aria-current={v === view ? 'page' : undefined}
            data-testid={`view-${v}`}
          >
            {tn(v)}
          </Link>
        ))}
      </nav>
      {children}
    </>
  );
  return (
    <>
      <ProjectSubnav
        projectId={project.id}
        current={view}
        showBudget={hasPermission(session.permissions, ['project.manage_budget', 'report.read'])}
      />
      <div className="page-head">
        <div>
          <h1>{t('title')}</h1>
          <p className="muted">
            <span className="mono">{project.code}</span> ·{' '}
            {locale === 'ar' && project.titleAr ? project.titleAr : project.title}
          </p>
        </div>
        {action}
      </div>
      {procedure ? (
        <WorkLayout
          projectId={project.id}
          procedure={procedure}
          people={Object.fromEntries(
            project.members.map((m) => [m.membershipId, m.displayName] as const),
          )}
          locale={locale === 'ar' ? 'ar' : 'en'}
          view={view}
          filters={filters}
          counts={countByStage(tasks)}
          total={tasks.length}
          canAssign={hasPermission(session.permissions, 'task.update') && !project.readOnly}
          canPrepare={
            hasPermission(session.permissions, 'task.create') &&
            project.capabilities.update &&
            !project.readOnly
          }
        >
          {body}
        </WorkLayout>
      ) : (
        body
      )}
    </>
  );
}
