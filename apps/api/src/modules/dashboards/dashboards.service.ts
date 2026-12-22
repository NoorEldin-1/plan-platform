import { Injectable } from '@nestjs/common';
import { Prisma, type Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import type { Actor } from '../organizations/actor.js';
import { notFound } from '../organizations/errors.js';
import { availableMinutes } from '../capacity/index.js';
import { BudgetsService, type ProjectBudgetSummary } from '../budgets/index.js';
import { ChangeRequestsService } from '../change-requests/index.js';
import { canReadProject, projectResource, ProjectsService } from '../projects/index.js';
import { RisksService } from '../risks/index.js';
import { SprintsService } from '../sprints/index.js';
import { projectsTaskProgress } from '../tasks/index.js';
import { dayInZone, daysBetween, resolvePeriod, type ReportPeriod } from './dashboards.dates.js';
import type {
  ApprovalsMetricDto,
  DrilldownDto,
  DrilldownItemDto,
  ExceptionDto,
  ExecutiveDashboardDto,
  ProjectBudgetDto,
  ProjectRowDto,
} from './dashboards.dto.js';
import { DashboardCache } from './dashboards.cache.js';
import { achievedOnTime, projectHealth, ratio } from './dashboards.math.js';
import type { DrilldownMetric, DrilldownQuery, ExecutiveQuery } from './dashboards.schemas.js';

/** The table lists at most this many projects (worst health first); every metric still covers all of them. */
export const MAX_PROJECT_ROWS = 100;
const MAX_EXCEPTIONS = 50;
const OPEN_TASK_EXCLUDED = ['completed', 'cancelled'] as const;
const day = (d: Date): string => d.toISOString().slice(0, 10);

interface ScopedProject {
  id: string;
  code: string;
  title: string;
  titleAr: string | null;
  status: string;
  targetDate: Date;
  /** A manual health override (replaces the calculated health while the project is Active). */
  healthOverride: string | null;
  taskReadable: boolean;
}

interface Context {
  now: Date;
  timeZone: string;
  today: string;
  period: ReportPeriod;
  filters: ExecutiveDashboardDto['filters'];
  projects: ScopedProject[];
  byId: Map<string, ScopedProject>;
  /** Projects whose tasks the caller may read (`task.read`). */
  taskProjectIds: string[];
  projectIds: string[];
}

interface PendingApproval {
  id: string;
  name: string;
  createdAt: Date;
  escalated: boolean;
  overdue: boolean;
}

/**
 * Executive dashboard (task 2.13, spec p.10 and p.4). One read-only module: every figure is computed from the
 * records the caller may see, inside the caller's tenant transaction (RLS), after the same project-visibility rule
 * as the project list plus `report.read` on the project (tasks additionally need `task.read`). Existing read models
 * are reused: budgets, risks, sprints, change requests and task progress; nothing is computed twice.
 *
 * Rulings where the specification is silent are documented in `docs/executive-dashboard.md`.
 */
@Injectable()
export class DashboardsService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly budgets: BudgetsService,
    private readonly risks: RisksService,
    private readonly sprints: SprintsService,
    private readonly changeRequests: ChangeRequestsService,
  ) {}

  private readonly cache = new DashboardCache<ExecutiveDashboardDto>();

  // ---- scope -------------------------------------------------------------------------------------

  private async context(tx: Tx, actor: Actor, q: Partial<ExecutiveQuery>): Promise<Context> {
    const now = new Date();
    const org = await tx.organization.findUniqueOrThrow({
      where: { id: actor.organizationId },
      select: { timeZone: true },
    });
    const timeZone = org.timeZone;
    const today = dayInZone(now, timeZone);
    const period = resolvePeriod(today, timeZone, q.from, q.to);

    const rows = await tx.project.findMany({
      where: {
        organizationId: actor.organizationId,
        status: { not: 'archived' },
        ...(q.workspaceId ? { workspaceId: q.workspaceId } : {}),
        ...(q.departmentId ? { departmentId: q.departmentId } : {}),
        ...(q.projectId ? { id: q.projectId } : {}),
      },
      select: {
        id: true,
        code: true,
        title: true,
        titleAr: true,
        status: true,
        targetDate: true,
        healthOverride: true,
        workspaceId: true,
        departmentId: true,
        ownerMembershipId: true,
        visibility: true,
        deletedAt: true,
        organizationId: true,
        members: { where: { membershipId: actor.membershipId }, select: { id: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const projects: ScopedProject[] = [];
    for (const r of rows) {
      if (!canReadProject(actor.principal, r, r.members.length > 0)) continue;
      const resource = projectResource(r);
      if (!can(actor.principal, 'report.read', resource)) continue;
      projects.push({
        id: r.id,
        code: r.code,
        title: r.title,
        titleAr: r.titleAr,
        status: r.status,
        targetDate: r.targetDate,
        healthOverride: r.healthOverride,
        taskReadable: can(actor.principal, 'task.read', resource),
      });
    }
    // A project filter that is not visible is indistinguishable from one that does not exist.
    if (q.projectId && projects.length === 0) throw notFound('Project');
    return {
      now,
      timeZone,
      today,
      period,
      filters: {
        workspaceId: q.workspaceId ?? null,
        departmentId: q.departmentId ?? null,
        projectId: q.projectId ?? null,
      },
      projects,
      byId: new Map(projects.map((p) => [p.id, p])),
      taskProjectIds: projects.filter((p) => p.taskReadable).map((p) => p.id),
      projectIds: projects.map((p) => p.id),
    };
  }

  // ---- metric building blocks ---------------------------------------------------------------------

  /** Open = neither completed nor cancelled; overdue = a due day before today (tenant-local); no due day = never. */
  private overdueTaskWhere(c: Context, orgId: string): Prisma.TaskWhereInput {
    return {
      organizationId: orgId,
      projectId: { in: c.taskProjectIds },
      deletedAt: null,
      status: { notIn: [...OPEN_TASK_EXCLUDED] },
      dueDate: { not: null, lt: new Date(`${c.today}T00:00:00Z`) },
    };
  }

  /**
   * Tasks that reached Completed inside the period (completion events in the status history) and are still
   * completed now. A task completed twice in the period counts once; one reopened afterwards does not count.
   */
  private completedTasks(tx: Tx, orgId: string, c: Context, limit: number) {
    if (c.taskProjectIds.length === 0) return Promise.resolve([]);
    return tx.$queryRaw<
      { id: string; code: string; title: string; project_id: string; completed_at: Date }[]
    >(Prisma.sql`
      SELECT t.id::text AS id, t.code, t.title, t.project_id::text AS project_id,
             max(h.created_at) AS completed_at
        FROM task_status_history h
        JOIN tasks t ON t.organization_id = h.organization_id AND t.id = h.task_id
       WHERE h.organization_id = ${orgId}::uuid
         AND h.project_id = ANY(${c.taskProjectIds}::uuid[])
         AND h.to_status = 'completed'
         AND h.created_at >= ${c.period.start}
         AND h.created_at < ${c.period.end}
         AND t.status = 'completed'
         AND t.deleted_at IS NULL
       GROUP BY t.id, t.code, t.title, t.project_id
       ORDER BY max(h.created_at) DESC, t.id
       LIMIT ${limit}`);
  }

  private async completedTaskCount(tx: Tx, orgId: string, c: Context): Promise<number> {
    if (c.taskProjectIds.length === 0) return 0;
    const rows = await tx.$queryRaw<{ n: bigint }[]>(Prisma.sql`
      SELECT count(DISTINCT t.id) AS n
        FROM task_status_history h
        JOIN tasks t ON t.organization_id = h.organization_id AND t.id = h.task_id
       WHERE h.organization_id = ${orgId}::uuid
         AND h.project_id = ANY(${c.taskProjectIds}::uuid[])
         AND h.to_status = 'completed'
         AND h.created_at >= ${c.period.start}
         AND h.created_at < ${c.period.end}
         AND t.status = 'completed'
         AND t.deleted_at IS NULL`);
    return Number(rows[0]?.n ?? 0);
  }

  /** Milestones achieved inside the period (tenant-local days); the due day is the baseline. */
  private async achievedMilestones(tx: Tx, orgId: string, c: Context) {
    if (c.projectIds.length === 0) return [];
    const rows = await tx.milestone.findMany({
      where: {
        organizationId: orgId,
        projectId: { in: c.projectIds },
        status: 'achieved',
        achievedAt: { gte: c.period.start, lt: c.period.end },
      },
      select: {
        id: true,
        name: true,
        nameAr: true,
        projectId: true,
        dueDate: true,
        achievedAt: true,
      },
      orderBy: [{ achievedAt: 'desc' }, { id: 'asc' }],
    });
    return rows.map((m) => {
      const achievedDay = dayInZone(m.achievedAt as Date, c.timeZone);
      return { ...m, achievedDay, onTime: achievedOnTime(achievedDay, day(m.dueDate)) };
    });
  }

  private async pendingApprovals(
    tx: Tx,
    actor: Actor,
    c: Context,
  ): Promise<PendingApproval[] | null> {
    // Same rule as the approvals list with scope=all: organization-wide visibility needs approval.read at org level.
    if (!can(actor.principal, 'approval.read', orgResource(actor.organizationId))) return null;
    const rows = await tx.approvalRequest.findMany({
      where: { organizationId: actor.organizationId, status: 'pending' },
      select: {
        id: true,
        createdAt: true,
        template: { select: { name: true } },
        steps: { where: { status: 'active' }, select: { dueAt: true, escalatedAt: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.template.name,
      createdAt: r.createdAt,
      escalated: r.steps.some((s) => s.escalatedAt !== null),
      overdue: r.steps.some((s) => s.dueAt !== null && s.dueAt < c.now),
    }));
  }

  private approvalAgeDays(c: Context, createdAt: Date): number {
    return Math.max(0, daysBetween(dayInZone(createdAt, c.timeZone), c.today));
  }

  private approvalsMetric(pending: PendingApproval[] | null, c: Context): ApprovalsMetricDto {
    if (!pending)
      return {
        available: false,
        count: null,
        oldestAgeDays: null,
        oldestCreatedAt: null,
        escalated: null,
        overdue: null,
      };
    const oldest = pending[0]; // ordered by creation
    return {
      available: true,
      count: pending.length,
      oldestAgeDays: oldest ? this.approvalAgeDays(c, oldest.createdAt) : null,
      oldestCreatedAt: oldest ? oldest.createdAt.toISOString() : null,
      escalated: pending.filter((p) => p.escalated).length,
      overdue: pending.filter((p) => p.overdue).length,
    };
  }

  private budgetDto(b: ProjectBudgetSummary | undefined): ProjectBudgetDto | null {
    return b
      ? {
          currency: b.currency,
          planned: b.planned,
          actual: b.actual,
          variance: b.variance,
          utilization: b.utilization,
          alertThreshold: b.alertThreshold,
          overThreshold: b.overThreshold,
        }
      : null;
  }

  // ---- executive dashboard -------------------------------------------------------------------------

  /** Latest audit row of the organization: changes on every audited write (cache invalidation, see the cache). */
  private async dataVersion(tx: Tx, org: string): Promise<string> {
    const last = await tx.auditLog.findFirst({
      where: { organizationId: org },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, createdAt: true },
    });
    return last ? `${last.createdAt.toISOString()}/${last.id}` : 'none';
  }

  async executive(actor: Actor, q: ExecutiveQuery): Promise<ExecutiveDashboardDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      // Authorization is recomputed on every request; only the aggregates are cached, keyed by what the caller sees.
      // INVARIANT: the cached result is a pure function of `view` below. Any figure that starts to depend on WHO is
      // asking (a hidden amount, "my approvals", per-user ordering) must be added to `view`, or it will leak between
      // users of the same organization for up to the TTL. dashboards.cache.service.unit.test.ts guards the wiring.
      const c = await this.context(tx, actor, q);
      const scope = {
        organizationId: org,
        view: {
          today: c.today,
          timeZone: c.timeZone,
          period: c.period,
          filters: c.filters,
          projects: c.projects.map((p) => [p.id, p.taskReadable]),
          approvals: can(actor.principal, 'approval.read', orgResource(org)),
        },
      };
      const version = await this.dataVersion(tx, org);
      const cached = this.cache.get(scope, version);
      if (cached) return cached;
      const result = await this.computeExecutive(tx, actor, c);
      this.cache.set(scope, version, result);
      return result;
    });
  }

  private async computeExecutive(tx: Tx, actor: Actor, c: Context): Promise<ExecutiveDashboardDto> {
    const org = actor.organizationId;
    const ids = c.projectIds;

    const [
      budgetRows,
      riskRows,
      progress,
      overdueMilestoneRows,
      overdueTasks,
      completed,
      milestones,
      pending,
      effort,
    ] = await Promise.all([
      this.budgets.summaryForProjects(tx, org, ids),
      this.risks.projectRiskStats(tx, org, ids),
      projectsTaskProgress(tx, org, ids),
      tx.milestone.findMany({
        where: {
          organizationId: org,
          projectId: { in: ids },
          status: 'open',
          dueDate: { lt: new Date(`${c.today}T00:00:00Z`) },
        },
        select: { id: true, name: true, nameAr: true, projectId: true, dueDate: true },
        orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
      }),
      c.taskProjectIds.length ? tx.task.count({ where: this.overdueTaskWhere(c, org) }) : 0,
      this.completedTaskCount(tx, org, c),
      this.achievedMilestones(tx, org, c),
      this.pendingApprovals(tx, actor, c),
      this.workload(tx, org, c),
    ]);

    const budgetOf = new Map(budgetRows.map((b) => [b.projectId, b]));
    const riskOf = new Map(riskRows.map((r) => [r.projectId, r]));
    const overdueMsOf = new Map<string, number>();
    for (const m of overdueMilestoneRows)
      overdueMsOf.set(m.projectId, (overdueMsOf.get(m.projectId) ?? 0) + 1);

    const healthOf = new Map(
      c.projects.map((p) => {
        const calculated = projectHealth(p.status, {
          overdueMilestones: overdueMsOf.get(p.id) ?? 0,
          blockingRisks: riskOf.get(p.id)?.blocking ?? 0,
          budgetOverThreshold: budgetOf.get(p.id)?.overThreshold ?? false,
        });
        // A manual override replaces the calculated value (the reasons stay: they explain the calculation).
        const health =
          calculated.health && p.healthOverride
            ? p.healthOverride === 'on_track'
              ? 'on_track'
              : 'at_risk'
            : calculated.health;
        return [p.id, { health, reasons: calculated.reasons }] as const;
      }),
    );

    // Rows: at-risk projects first, then by title; read models for sprint and change requests only for what is shown.
    const sorted = [...c.projects].sort((a, b) => {
      const rank = (p: ScopedProject): number => (healthOf.get(p.id)?.health === 'at_risk' ? 0 : 1);
      return rank(a) - rank(b) || a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1);
    });
    const shown = sorted.slice(0, MAX_PROJECT_ROWS);
    const shownIds = shown.map((p) => p.id);
    const [sprintRows, crRows] = await Promise.all([
      this.sprints.activeSprintSummary(tx, org, shownIds),
      this.changeRequests.pendingCounts(tx, org, shownIds),
    ]);
    const sprintOf = new Map(sprintRows.map((s) => [s.projectId, s]));
    const crOf = new Map(crRows.map((r) => [r.projectId, r.pending]));

    const rows: ProjectRowDto[] = shown.map((p) => {
      const h = healthOf.get(p.id) ?? { health: null, reasons: [] };
      const pr = progress.get(p.id) ?? { completed: 0, eligible: 0, ratio: null };
      const sprint = sprintOf.get(p.id);
      return {
        id: p.id,
        code: p.code,
        title: p.title,
        titleAr: p.titleAr,
        status: p.status,
        targetDate: day(p.targetDate),
        health: h.health,
        reasons: h.reasons,
        progress: {
          completed: pr.completed,
          eligible: pr.eligible,
          ratio: ratio(pr.completed, pr.eligible),
        },
        overdueMilestones: overdueMsOf.get(p.id) ?? 0,
        openRisks: riskOf.get(p.id)?.open ?? 0,
        blockingRisks: riskOf.get(p.id)?.blocking ?? 0,
        pendingChangeRequests: crOf.get(p.id) ?? 0,
        activeSprint: sprint
          ? {
              name: sprint.name,
              endDate: sprint.endDate,
              completedPoints: sprint.points.completed,
              plannedPoints: sprint.points.planned,
            }
          : null,
        budget: this.budgetDto(budgetOf.get(p.id)),
        href: `/projects/${p.id}/overview`,
      };
    });

    const active = c.projects.filter((p) => p.status === 'active');
    const onTime = milestones.filter((m) => m.onTime).length;

    const exceptions: ExceptionDto[] = [];
    for (const m of overdueMilestoneRows) {
      const p = c.byId.get(m.projectId);
      if (!p) continue;
      exceptions.push({
        kind: 'overdue_milestone',
        title: m.name,
        titleAr: m.nameAr,
        projectId: p.id,
        projectCode: p.code,
        dueDate: day(m.dueDate),
        daysLate: daysBetween(day(m.dueDate), c.today),
        count: null,
        ageDays: null,
        href: `/projects/${p.id}/overview`,
      });
    }
    for (const p of sorted) {
      const h = healthOf.get(p.id);
      const blocking = riskOf.get(p.id)?.blocking ?? 0;
      if (h?.reasons.includes('blocking_risks'))
        exceptions.push(
          this.projectException('blocking_risks', p, `/projects/${p.id}/risks`, blocking),
        );
      const b = budgetOf.get(p.id);
      if (h?.reasons.includes('budget_threshold') && b)
        exceptions.push(
          this.projectException('budget_threshold', p, `/projects/${p.id}/budget`, null),
        );
    }
    for (const a of pending ?? []) {
      if (!a.escalated && !a.overdue) continue;
      exceptions.push({
        kind: a.escalated ? 'escalated_approval' : 'overdue_approval',
        title: a.name,
        titleAr: null,
        projectId: null,
        projectCode: null,
        dueDate: null,
        daysLate: null,
        count: null,
        ageDays: this.approvalAgeDays(c, a.createdAt),
        href: `/approvals/requests/${a.id}`,
      });
    }

    return {
      generatedAt: c.now.toISOString(),
      timeZone: c.timeZone,
      today: c.today,
      period: { from: c.period.from, to: c.period.to },
      filters: c.filters,
      visibleProjects: c.projects.length,
      metrics: {
        activeProjects: {
          count: active.length,
          atRisk: active.filter((p) => healthOf.get(p.id)?.health === 'at_risk').length,
        },
        overdueTasks: { count: overdueTasks },
        completedTasks: { count: completed },
        onTimeDelivery: {
          onTime,
          denominator: milestones.length,
          sampleSize: milestones.length,
          ratio: ratio(onTime, milestones.length),
        },
        pendingApprovals: this.approvalsMetric(pending, c),
        budget: {
          totals: this.budgets.aggregate(budgetRows),
          projects: budgetRows.length,
        },
        workload: effort,
        marketing: { available: false, reason: 'studio_not_enabled' },
      },
      projects: rows,
      projectsTruncated: c.projects.length > shown.length,
      exceptions: exceptions.slice(0, MAX_EXCEPTIONS),
    };
  }

  private projectException(
    kind: 'blocking_risks' | 'budget_threshold',
    p: ScopedProject,
    href: string,
    count: number | null,
  ): ExceptionDto {
    return {
      kind,
      title: p.title,
      titleAr: p.titleAr,
      projectId: p.id,
      projectCode: p.code,
      dueDate: null,
      daysLate: null,
      count,
      ageDays: null,
      href,
    };
  }

  /**
   * Assigned effort: the estimate of every open LEAF task that has an assignee (a parent's estimate would count its
   * subtasks twice); tasks without an estimate are reported separately. Available minutes come from the capacity module
   * (task 3.10) for the people holding that work over the report period; zero is the explicit state "unavailable".
   */
  private async workload(
    tx: Tx,
    org: string,
    c: Context,
  ): Promise<ExecutiveDashboardDto['metrics']['workload']> {
    const base = {
      assignedMinutes: 0,
      assignedTasks: 0,
      unestimatedTasks: 0,
      availableMinutes: null,
      utilizationBp: null,
      capacity: 'unavailable',
    } as const;
    if (c.taskProjectIds.length === 0) return base;
    const where: Prisma.TaskWhereInput = {
      organizationId: org,
      projectId: { in: c.taskProjectIds },
      deletedAt: null,
      status: { notIn: [...OPEN_TASK_EXCLUDED] },
      children: { none: { deletedAt: null } },
      assignees: { some: {} },
    };
    const [agg, unestimated, people] = await Promise.all([
      tx.task.aggregate({ where, _sum: { estimateMinutes: true }, _count: { _all: true } }),
      tx.task.count({ where: { ...where, estimateMinutes: null } }),
      // GROUP BY in SQL: Prisma's `distinct` deduplicates in memory, which shipped every assignment of the scope
      // (~95,000 rows on the representative dataset) to the API on each dashboard load.
      tx.taskAssignee.groupBy({
        by: ['membershipId'],
        where: { organizationId: org, task: where },
      }),
    ]);
    const assignedMinutes = agg._sum.estimateMinutes ?? 0;
    // Available = schedule - holidays - approved leave of the people carrying that work, over the report period.
    const available = await availableMinutes(
      tx,
      org,
      people.map((p) => p.membershipId),
      c.period.from,
      c.period.to,
    );
    return {
      assignedMinutes,
      assignedTasks: agg._count._all,
      unestimatedTasks: unestimated,
      availableMinutes: people.length === 0 ? null : available,
      // Zero available time is a state, never a ratio.
      utilizationBp:
        available > 0
          ? Math.floor((2 * assignedMinutes * 10_000 + available) / (2 * available))
          : null,
      capacity: available > 0 ? 'available' : 'unavailable',
    };
  }

  // ---- drill-down ----------------------------------------------------------------------------------

  /**
   * The authorized records behind one metric. Same scope and filters as the dashboard, so the list always
   * reconciles with the number: `total` is the metric value, `items` the newest `limit` of them.
   */
  async drilldown(actor: Actor, metric: DrilldownMetric, q: DrilldownQuery): Promise<DrilldownDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      const c = await this.context(tx, actor, q);
      const limit = q.limit;
      const item = (
        base: Pick<DrilldownItemDto, 'id' | 'title' | 'href'> & Partial<DrilldownItemDto>,
        projectId: string | null,
      ): DrilldownItemDto => {
        const p = projectId ? c.byId.get(projectId) : undefined;
        return {
          titleAr: null,
          projectId: p?.id ?? null,
          projectCode: p?.code ?? null,
          status: null,
          dueDate: null,
          at: null,
          onTime: null,
          ageDays: null,
          escalated: null,
          overdue: null,
          money: null,
          ...base,
        };
      };

      switch (metric) {
        case 'active-projects':
        case 'at-risk-projects': {
          const [budgetRows, riskRows, overdueMs] = await Promise.all([
            this.budgets.summaryForProjects(tx, org, c.projectIds),
            this.risks.projectRiskStats(tx, org, c.projectIds),
            tx.milestone.groupBy({
              by: ['projectId'],
              where: {
                organizationId: org,
                projectId: { in: c.projectIds },
                status: 'open',
                dueDate: { lt: new Date(`${c.today}T00:00:00Z`) },
              },
              _count: { _all: true },
            }),
          ]);
          const budgetOf = new Map(budgetRows.map((b) => [b.projectId, b]));
          const riskOf = new Map(riskRows.map((r) => [r.projectId, r]));
          const msOf = new Map(overdueMs.map((m) => [m.projectId, m._count._all]));
          const all = c.projects
            .filter((p) => p.status === 'active')
            .filter(
              (p) =>
                metric === 'active-projects' ||
                projectHealth(p.status, {
                  overdueMilestones: msOf.get(p.id) ?? 0,
                  blockingRisks: riskOf.get(p.id)?.blocking ?? 0,
                  budgetOverThreshold: budgetOf.get(p.id)?.overThreshold ?? false,
                }).health === 'at_risk',
            );
          return {
            metric,
            total: all.length,
            items: all.slice(0, limit).map((p) =>
              item(
                {
                  id: p.id,
                  title: p.title,
                  titleAr: p.titleAr,
                  status: p.status,
                  dueDate: day(p.targetDate),
                  href: `/projects/${p.id}/overview`,
                },
                p.id,
              ),
            ),
          };
        }
        case 'overdue-tasks': {
          if (c.taskProjectIds.length === 0) return { metric, total: 0, items: [] };
          const where = this.overdueTaskWhere(c, org);
          const [total, rows] = await Promise.all([
            tx.task.count({ where }),
            tx.task.findMany({
              where,
              orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
              take: limit,
              select: {
                id: true,
                code: true,
                title: true,
                projectId: true,
                status: true,
                dueDate: true,
              },
            }),
          ]);
          return {
            metric,
            total,
            items: rows.map((t) =>
              item(
                {
                  id: t.id,
                  title: `${t.code} ${t.title}`,
                  status: t.status,
                  dueDate: t.dueDate ? day(t.dueDate) : null,
                  ageDays: t.dueDate ? daysBetween(day(t.dueDate), c.today) : null,
                  href: `/tasks/${t.id}`,
                },
                t.projectId,
              ),
            ),
          };
        }
        case 'completed-tasks': {
          const [total, rows] = await Promise.all([
            this.completedTaskCount(tx, org, c),
            this.completedTasks(tx, org, c, limit),
          ]);
          return {
            metric,
            total,
            items: rows.map((t) =>
              item(
                {
                  id: t.id,
                  title: `${t.code} ${t.title}`,
                  status: 'completed',
                  at: t.completed_at.toISOString(),
                  href: `/tasks/${t.id}`,
                },
                t.project_id,
              ),
            ),
          };
        }
        case 'on-time-milestones': {
          const rows = await this.achievedMilestones(tx, org, c);
          return {
            metric,
            total: rows.length,
            items: rows.slice(0, limit).map((m) =>
              item(
                {
                  id: m.id,
                  title: m.name,
                  titleAr: m.nameAr,
                  status: 'achieved',
                  dueDate: day(m.dueDate),
                  at: (m.achievedAt as Date).toISOString(),
                  onTime: m.onTime,
                  href: `/projects/${m.projectId}/overview`,
                },
                m.projectId,
              ),
            ),
          };
        }
        case 'pending-approvals': {
          const pending = await this.pendingApprovals(tx, actor, c);
          if (!pending) throw notFound('Approvals');
          return {
            metric,
            total: pending.length,
            items: pending.slice(0, limit).map((a) =>
              item(
                {
                  id: a.id,
                  title: a.name,
                  status: 'pending',
                  at: a.createdAt.toISOString(),
                  ageDays: this.approvalAgeDays(c, a.createdAt),
                  escalated: a.escalated,
                  overdue: a.overdue,
                  href: `/approvals/requests/${a.id}`,
                },
                null,
              ),
            ),
          };
        }
        case 'budget': {
          const rows = await this.budgets.summaryForProjects(tx, org, c.projectIds);
          return {
            metric,
            total: rows.length,
            items: rows.slice(0, limit).flatMap((b) => {
              const p = c.byId.get(b.projectId);
              if (!p) return [];
              return [
                item(
                  {
                    id: p.id,
                    title: p.title,
                    titleAr: p.titleAr,
                    status: b.status,
                    money: {
                      currency: b.currency,
                      planned: b.planned,
                      actual: b.actual,
                      variance: b.variance,
                    },
                    href: `/projects/${p.id}/budget`,
                  },
                  p.id,
                ),
              ];
            }),
          };
        }
      }
    });
  }
}
