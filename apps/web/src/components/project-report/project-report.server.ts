import 'server-only';
import { getLocale, getTranslations } from 'next-intl/server';
import { getFilesApi } from '../../lib/api/files.server';
import { getPlanningApi } from '../../lib/api/planning.server';
import { getProceduresApi } from '../../lib/api/procedures.server';
import { getProjectHealthApi } from '../../lib/api/project-health.server';
import { getProjectsApi } from '../../lib/api/projects.server';
import type { ProjectDetail } from '../../lib/api/projects';
import { hasPermission } from '../../lib/permissions';
import type { Session } from '../../lib/session-model';
import { loadAllTasks } from '../project-views/view-page';
import type { SheetCell } from './xlsx';

export interface ReportSection {
  key: string;
  title: string;
  /** Header and rows; the same table is shown on the page and written to the workbook. */
  header: string[];
  rows: SheetCell[][];
}

export interface ProjectReport {
  project: ProjectDetail;
  name: string;
  facts: { label: string; value: SheetCell }[];
  figures: { label: string; value: string }[];
  sections: ReportSection[];
  /** Sections the caller may not read, or that failed to load. Named in the report so nobody takes it as complete. */
  missing: string[];
  tasksTruncated: boolean;
}

const day = (v: string | null | undefined): SheetCell => (v ? { day: v.slice(0, 10) } : null);
const hours = (minutes: number | null): number | null =>
  minutes === null ? null : Math.round((minutes / 60) * 100) / 100;

/**
 * Everything the caller may read about one project. The project itself must load; every other part is read on its own,
 * and one that cannot be read is listed in `missing`.
 */
export async function loadProjectReport(id: string, session: Session): Promise<ProjectReport> {
  const project = await (await getProjectsApi()).getProject(id);
  const [t, ts, tp, tr, tc, tv, tst, tsp, tpr, locale] = await Promise.all([
    getTranslations('projectReport'),
    getTranslations('tasks.status'),
    getTranslations('tasks.priority'),
    getTranslations('planning.risks.status'),
    getTranslations('planning.changes.status'),
    getTranslations('procedures.tab.status'),
    getTranslations('projects.status'),
    getTranslations('planning.sprints.status'),
    getTranslations('projectReport.roles'),
    getLocale(),
  ]);
  const ar = locale === 'ar';
  const local = (en: string, arabic: string | null | undefined) => (ar && arabic ? arabic : en);
  const missing: string[] = [];
  async function part<T>(key: string, allowed: boolean, read: () => Promise<T>): Promise<T | null> {
    if (allowed && !session.mock) {
      try {
        return await read();
      } catch {
        // Named below: the report says which part is not in it.
      }
    }
    missing.push(t(`sections.${key}`));
    return null;
  }
  const can = (p: Parameters<typeof hasPermission>[1]) => hasPermission(session.permissions, p);
  const planning = await getPlanningApi();
  const [health, all, procedure, risks, sprints, changes, budget, files, studio] =
    await Promise.all([
      getProjectHealthApi()
        .then((api) => api.getHealth(id))
        .catch(() => null),
      part('tasks', can('task.read'), () => loadAllTasks(id)),
      project.procedure
        ? part('stages', can('procedure.read'), async () =>
            (await getProceduresApi()).getProjectProcedure(id),
          )
        : null,
      part('risks', can('project.read'), () => planning.listRisks(id)),
      part('sprints', can('task.read'), () => planning.listSprints(id)),
      part('changes', can('project.read'), () => planning.listChangeRequests(id)),
      part('budget', can(['project.manage_budget', 'report.read']), () => planning.getBudget(id)),
      part('files', can('file.read'), async () =>
        (await getFilesApi()).listFiles({ resourceType: 'project', resourceId: id }),
      ),
      can('file.read') && !session.mock
        ? getFilesApi()
            .then((api) => api.listFiles({ resourceType: 'project_studio', resourceId: id }))
            .catch(() => {
              missing.push(t('sections.studio'));
              return null;
            })
        : null,
    ]);

  const tasks = all?.tasks ?? [];
  const live = tasks.filter((x) => x.status !== 'cancelled');
  const done = live.filter((x) => x.status === 'completed');
  const overdue = live.filter((x) => x.overdue);
  const total = (pick: (x: (typeof live)[number]) => number | null) =>
    hours(live.reduce((n, x) => n + (pick(x) ?? 0), 0)) ?? 0;
  const num = (n: number) => new Intl.NumberFormat(ar ? 'ar-EG' : 'en-US').format(n);
  const col = (...keys: string[]) => keys.map((k) => t(`cols.${k}`));

  const sections: ReportSection[] = [];
  const add = (key: string, header: string[], rows: SheetCell[][]) =>
    sections.push({ key, title: t(`sections.${key}`), header, rows });

  if (procedure)
    add(
      'stages',
      col('code', 'stage', 'status', 'weight', 'tasks', 'tasksDone', 'started', 'finished'),
      procedure.stages.map((s) => {
        const own = live.filter((x) => x.stageCode === s.code);
        return [
          s.code,
          local(s.name, s.nameAr),
          tv(s.status),
          s.weight,
          s.kind === 'stage' ? own.length : null,
          s.kind === 'stage' ? own.filter((x) => x.status === 'completed').length : null,
          day(s.startedAt),
          day(s.completedAt),
        ];
      }),
    );
  if (all)
    add(
      'tasks',
      col(
        'code',
        'task',
        'stage',
        'status',
        'priority',
        'assignees',
        'start',
        'due',
        'late',
        'estimate',
        'logged',
      ),
      tasks.map((x) => [
        x.code,
        x.title,
        x.stageCode ?? null,
        ts(x.status),
        tp(x.priority),
        x.assignees.map((a) => a.displayName).join(', '),
        day(x.startDate),
        day(x.dueDate),
        x.overdue ? t('yes') : null,
        hours(x.estimateMinutes),
        hours(x.actualMinutes),
      ]),
    );
  add(
    'milestones',
    col('milestone', 'due', 'status', 'finished'),
    project.milestones.map((m) => [
      local(m.name, m.nameAr),
      day(m.dueDate),
      m.status === 'achieved' ? t('achieved') : m.overdue ? t('late') : t('open'),
      day(m.achievedAt),
    ]),
  );
  add(
    'deliverables',
    col('deliverable', 'required', 'due', 'status', 'finished'),
    project.deliverables.map((d) => [
      local(d.name, d.nameAr),
      d.required ? t('yes') : t('no'),
      day(d.dueDate),
      d.status === 'done' ? t('done') : t('open'),
      day(d.completedAt),
    ]),
  );
  if (sprints)
    add(
      'sprints',
      col(
        'sprint',
        'goal',
        'status',
        'start',
        'end',
        'tasks',
        'unfinished',
        'points',
        'pointsDone',
      ),
      sprints.items.map((s) => [
        s.name,
        s.goal,
        tsp(s.status),
        day(s.startDate),
        day(s.endDate),
        s.taskCount,
        s.unfinishedCount,
        s.points.planned,
        s.points.completed,
      ]),
    );
  if (risks)
    add(
      'risks',
      col(
        'code',
        'risk',
        'description',
        'score',
        'probability',
        'impact',
        'status',
        'owner',
        'response',
        'due',
      ),
      [...risks.items]
        .sort((a, b) => b.score - a.score)
        .map((r) => [
          r.code,
          r.title,
          r.description,
          r.score,
          r.probability,
          r.impact,
          tr(r.status),
          r.owner.displayName,
          r.response,
          day(r.dueDate),
        ]),
    );
  if (changes)
    add(
      'changes',
      col('code', 'change', 'status', 'days', 'cost', 'currency', 'requestedBy', 'note'),
      changes.items.map((c) => [
        c.code,
        c.title,
        tc(c.status),
        c.timeImpactDays,
        Number(c.costImpact),
        c.currency,
        c.requestedBy.displayName,
        c.decisionNote,
      ]),
    );
  if (budget)
    add(
      'budget',
      col('line', 'planned', 'spent', 'remaining', 'currency'),
      budget.lines.length
        ? [
            ...budget.lines.map((b) => [
              local(b.name, b.nameAr),
              Number(b.planned),
              Number(b.actual),
              Number(b.variance),
              budget.currency,
            ]),
            [
              t('total'),
              Number(budget.totals.planned),
              Number(budget.totals.actual),
              Number(budget.totals.variance),
              budget.currency,
            ],
          ]
        : [],
    );
  add(
    'team',
    all
      ? col('person', 'role', 'tasks', 'tasksDone', 'tasksLate', 'logged')
      : col('person', 'role'),
    project.members.map((m) => {
      const own = live.filter((x) => x.assignees.some((a) => a.membershipId === m.membershipId));
      return [
        m.displayName,
        m.isOwner ? tpr('owner') : tpr(m.role),
        ...(all
          ? [
              own.length,
              own.filter((x) => x.status === 'completed').length,
              own.filter((x) => x.overdue).length,
              hours(own.reduce((n, x) => n + x.actualMinutes, 0)),
            ]
          : []),
      ];
    }),
  );
  const fileRows = (list: { fileName: string; mimeType: string; createdAt: string }[]) =>
    list.map((x): SheetCell[] => [x.fileName, x.mimeType, day(x.createdAt)]);
  if (files) add('files', col('file', 'type', 'uploaded'), fileRows(files));
  if (studio) add('studio', col('file', 'type', 'uploaded'), fileRows(studio));

  const openRisks = risks?.items.filter((r) => r.status === 'open') ?? null;
  return {
    project,
    name: local(project.title, project.titleAr),
    facts: [
      { label: t('facts.code'), value: project.code },
      { label: t('facts.client'), value: project.clientReference },
      { label: t('facts.owner'), value: project.owner.displayName },
      { label: t('facts.status'), value: tst(project.status) },
      {
        label: t('facts.health'),
        value: health?.effective ? t(`health.${health.effective}`) : null,
      },
      {
        label: t('facts.stage'),
        value: procedure?.progress.currentStage
          ? `${procedure.progress.currentStage.code} · ${local(
              procedure.progress.currentStage.name,
              procedure.progress.currentStage.nameAr,
            )}`
          : null,
      },
      { label: t('facts.start'), value: day(project.startDate) },
      { label: t('facts.target'), value: day(project.targetDate) },
      { label: t('facts.objective'), value: project.objective },
      { label: t('facts.scope'), value: project.scope },
    ],
    figures: [
      ...(procedure
        ? [
            {
              label: t('figures.progress'),
              value: `${num(Math.round(procedure.progress.progress))}%`,
            },
          ]
        : []),
      ...(all
        ? [
            {
              label: t('figures.done'),
              value: t('of', { done: num(done.length), total: num(live.length) }),
            },
            { label: t('figures.overdue'), value: num(overdue.length) },
            { label: t('figures.estimate'), value: num(total((x) => x.estimateMinutes)) },
            { label: t('figures.logged'), value: num(total((x) => x.actualMinutes)) },
          ]
        : []),
      {
        label: t('figures.milestones'),
        value: t('of', {
          done: num(project.summary.milestonesAchieved),
          total: num(project.summary.milestonesTotal),
        }),
      },
      ...(openRisks ? [{ label: t('figures.risks'), value: num(openRisks.length) }] : []),
    ],
    sections,
    missing,
    tasksTruncated: all?.truncated ?? false,
  };
}
