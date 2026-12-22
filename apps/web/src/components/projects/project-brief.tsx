import Link from 'next/link';
import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { Badge, Card, Progress } from '@plan/ui';
import { getFilesApi } from '../../lib/api/files.server';
import { getPlanningApi } from '../../lib/api/planning.server';
import { getProceduresApi } from '../../lib/api/procedures.server';
import type { ProjectProcedure } from '../../lib/api/procedures';
import type { ProjectDetail } from '../../lib/api/projects';
import type { TaskSummary } from '../../lib/api/tasks';
import { getFormat } from '../../lib/server-format';
import { hasPermission } from '../../lib/permissions';
import type { Session } from '../../lib/session-model';

const quiet = <T,>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
const isOpen = (t: TaskSummary) => t.status !== 'completed' && t.status !== 'cancelled';

/**
 * The overview's summary of every other tab: a few facts each, linking to the tab itself. Each card loads on its
 * own terms: a section that fails or that the caller may not read is left out, the rest still shows.
 */
export async function ProjectBrief({
  project,
  procedure,
  tasks,
  session,
  locale,
}: {
  project: ProjectDetail;
  procedure: ProjectProcedure | null;
  /** Null when the caller may not read tasks. */
  tasks: TaskSummary[] | null;
  session: Session;
  locale: 'en' | 'ar';
}) {
  const can = (p: Parameters<typeof hasPermission>[1]) => hasPermission(session.permissions, p);
  const [t, tn, tp, f, planning] = await Promise.all([
    getTranslations('projects.brief'),
    getTranslations('planning.nav'),
    getTranslations('procedures.tab.status'),
    getFormat(),
    quiet(getPlanningApi()),
  ]);
  const [risks, sprints, budget, profile, files] = await Promise.all([
    planning ? quiet(planning.listRisks(project.id)) : null,
    planning && tasks ? quiet(planning.listSprints(project.id)) : null,
    planning && can(['project.manage_budget', 'report.read'])
      ? quiet(planning.getBudget(project.id))
      : null,
    can('procedure.read') && !session.mock
      ? quiet(getProceduresApi().then((api) => api.getProfile(project.id)))
      : null,
    can('file.read') && !session.mock
      ? quiet(
          getFilesApi().then((api) =>
            api.listFiles({ resourceType: 'project', resourceId: project.id }),
          ),
        )
      : null,
  ]);

  const base = `/projects/${encodeURIComponent(project.id)}`;
  const name = (x: { name: string; nameAr: string | null }) =>
    locale === 'ar' && x.nameAr ? x.nameAr : x.name;
  const card = (tab: string, title: string, body: ReactNode, href = `${base}/${tab}`) => (
    <Card className="pb-card" key={tab} data-testid={`brief-${tab}`}>
      <h2>
        <Link href={href}>{title}</Link>
      </h2>
      {body}
    </Card>
  );
  const facts = (rows: [string, ReactNode][]) => (
    <dl className="pb-facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
  const none = (text: string) => <p className="muted">{text}</p>;

  const live = (tasks ?? []).filter((x) => x.status !== 'cancelled');
  const done = live.filter((x) => x.status === 'completed').length;
  const overdue = live.filter((x) => x.overdue);
  const next = live
    .filter((x) => isOpen(x) && x.dueDate)
    .sort((a, b) => a.dueDate!.localeCompare(b.dueDate!))
    .slice(0, 3);
  const active = sprints?.items.find((s) => s.status === 'active');
  const upcoming = sprints?.items
    .filter((s) => s.status === 'planned')
    .sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  const sprint = active ?? upcoming;
  const topRisks = (risks?.items ?? [])
    .filter((r) => r.status === 'open')
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  const stage = procedure?.stages.find(
    (s) => s.code === procedure.progress.currentStage?.code && s.kind === 'stage',
  );
  const nextMilestone = [...project.milestones]
    .filter((m) => m.status !== 'achieved')
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0];

  return (
    <div className="pb-grid" data-testid="project-brief">
      {tasks
        ? card(
            'work',
            tn('work'),
            <>
              {stage ? (
                <p className="pb-stage">
                  <Link href={`${base}/board?stage=${encodeURIComponent(stage.code)}`}>
                    <b>{stage.code}</b> {name(stage)}
                  </Link>{' '}
                  <Badge tone={stage.status === 'in_progress' ? 'amber' : 'blue'}>
                    {tp(stage.status as 'open')}
                  </Badge>
                </p>
              ) : null}
              {procedure ? (
                <p className="muted" data-testid="status-line">
                  {procedure.progress.statusLine[locale]}
                </p>
              ) : null}
              {live.length ? (
                <>
                  <Progress value={done / live.length} label={t('tasksDone')} />
                  {facts([
                    [t('tasksDone'), `${f.num(done)}/${f.num(live.length)}`],
                    [
                      t('overdue'),
                      <span key="o" className={overdue.length ? 'pj-red' : undefined}>
                        {f.num(overdue.length)}
                      </span>,
                    ],
                  ])}
                  <ul className="pb-list">
                    {next.map((x) => (
                      <li key={x.id}>
                        <Link href={`/tasks/${encodeURIComponent(x.id)}`}>{x.title}</Link>
                        <span className={x.overdue ? 'pj-red' : 'muted'}>
                          {f.dateLong(x.dueDate!)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                none(t('noTasks'))
              )}
            </>,
            `${base}/board`,
          )
        : null}
      {risks
        ? card(
            'risks',
            tn('risks'),
            topRisks.length ? (
              <>
                {facts([
                  [t('openRisks'), f.num(risks.stats.open)],
                  [t('blocking'), f.num(risks.stats.blocking)],
                ])}
                <ul className="pb-list">
                  {topRisks.map((r) => (
                    <li key={r.id}>
                      <span>{r.title}</span>
                      <span className={`pj-score is-${r.zone}`} title={t('score')}>
                        {f.num(r.score)}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              none(t('noRisks'))
            ),
          )
        : null}
      {card(
        'timeline',
        tn('timeline'),
        <>
          {facts([
            [t('start'), f.dateLong(project.startDate)],
            [t('target'), f.dateLong(project.targetDate)],
          ])}
          {nextMilestone ? (
            <p>
              <span className="muted">{t('nextMilestone')}</span> {name(nextMilestone)},{' '}
              <span className={nextMilestone.overdue ? 'pj-red' : undefined}>
                {f.dateLong(nextMilestone.dueDate)}
              </span>
            </p>
          ) : (
            none(t('noMilestones'))
          )}
        </>,
      )}
      {sprints
        ? card(
            'sprints',
            tn('sprints'),
            sprint ? (
              <>
                <p>
                  <b>{sprint.name}</b>{' '}
                  <Badge tone={active ? 'green' : 'blue'}>
                    {active ? t('activeSprint') : t('nextSprint')}
                  </Badge>
                </p>
                {facts([
                  [t('dates'), `${f.dateLong(sprint.startDate)} – ${f.dateLong(sprint.endDate)}`],
                  [
                    t('tasksDone'),
                    `${f.num(sprint.taskCount - sprint.unfinishedCount)}/${f.num(sprint.taskCount)}`,
                  ],
                ])}
              </>
            ) : (
              none(t('noSprints'))
            ),
          )
        : null}
      {budget
        ? card(
            'budget',
            tn('budget'),
            budget.currency && budget.lines.length ? (
              <>
                <Progress
                  value={Math.min(1, Number(budget.totals.utilization ?? 0))}
                  label={t('spent')}
                />
                {facts([
                  [t('spent'), f.money(Number(budget.totals.actual), budget.currency)],
                  [t('planned'), f.money(Number(budget.totals.planned), budget.currency)],
                ])}
              </>
            ) : (
              none(t('noBudget'))
            ),
          )
        : null}
      {profile
        ? card(
            'profile',
            tn('profile'),
            facts([
              [t('environments'), f.num(profile.environments.length)],
              [
                t('linkedOutputs'),
                f.num(Object.values(profile.sections).reduce((n, s) => n + s.length, 0)),
              ],
            ]),
          )
        : null}
      {files
        ? card(
            'files',
            tn('files'),
            files.length ? (
              <ul className="pb-list">
                {files.slice(0, 3).map((x) => (
                  <li key={x.id}>
                    <span>{x.fileName}</span>
                  </li>
                ))}
                {files.length > 3 ? (
                  <li className="muted">{t('moreFiles', { count: files.length - 3 })}</li>
                ) : null}
              </ul>
            ) : (
              none(t('noFiles'))
            ),
          )
        : null}
    </div>
  );
}
