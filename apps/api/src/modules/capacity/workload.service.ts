import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { can } from '@plan/permissions';
import { dayInZone } from '../dashboards/dashboards.dates.js';
import type { Actor } from '../organizations/actor.js';
import { forbidden, unprocessable } from '../organizations/errors.js';
import { ProjectsService, canReadProject, projectResource } from '../projects/index.js';
import {
  assigneeShare,
  buildWeeks,
  carryOverdue,
  loadState,
  taskWindow,
  utilizationBp,
  type LoadState,
  type MemberCalendar,
  type TaskLoad,
  type UnavailableReason,
  type WeekResult,
} from './capacity.math.js';
import { CAPACITY_ERROR } from './capacity.service.js';
import { MAX_WORKLOAD_DAYS, MAX_WORKLOAD_MEMBERS, type WorkloadQuery } from './capacity.schemas.js';
import { loadCalendars } from './capacity.availability.js';
import { workloadScope } from './capacity.scope.js';
import { addDays, daysBetween, weekStart } from './capacity.time.js';

const day = (d: Date): string => d.toISOString().slice(0, 10);
const date = (s: string): Date => new Date(`${s}T00:00:00Z`);
const MAX_CONTRIBUTORS = 25;
const MAX_ITEMS = 50;

export interface ContributorDto {
  /** null when the task belongs to a project the caller cannot read (only its minutes are shown). */
  taskId: string | null;
  projectId: string | null;
  minutes: number;
}

export interface WeekDto extends Omit<WeekResult, 'contributors' | 'allocations'> {
  contributors: ContributorDto[];
  allocations: { allocationId: string | null; projectId: string | null; minutes: number }[];
}

/** One open task of a member in the period (or without dates), with their share of its estimate. */
export interface WorkItemDto {
  taskId: string;
  /** The member's share in minutes; null when the task has no estimate. */
  minutes: number | null;
  overdue: boolean;
  scheduled: boolean;
}

export interface WorkloadTaskDto {
  code: string;
  title: string;
  projectId: string;
  status: string;
  startDate: string | null;
  dueDate: string | null;
  estimateMinutes: number | null;
  version: number;
  assigneeIds: string[];
}

export interface TotalsDto {
  scheduledMinutes: number;
  holidayMinutes: number;
  leaveMinutes: number;
  availableMinutes: number;
  assignedMinutes: number;
  unavailableEffortMinutes: number;
  unestimatedTasks: number;
  allocatedMinutes: number;
  actualMinutes: number;
  utilizationBp: number | null;
  allocationBp: number | null;
  state: LoadState;
  unavailableReason: UnavailableReason | null;
  conflictWeeks: number;
  scheduledWorkOnUnavailable: boolean;
}

export interface MemberWorkloadDto {
  membershipId: string;
  displayName: string;
  departmentId: string | null;
  totals: TotalsDto;
  weeks: WeekDto[];
  /** Open assigned tasks with no dates: effort that cannot be placed in any week. */
  unscheduled: { tasks: number; unestimatedTasks: number; minutes: number };
  /** Open tasks of the period plus the undated ones, including those in projects the caller cannot read. */
  openTasks: number;
  overdueTasks: number;
  /** The same tasks one by one, only from projects the caller may read: overdue first, then by due date. */
  items: WorkItemDto[];
}

export interface WorkloadDto {
  period: { from: string; to: string; timeZone: string };
  generatedAt: string;
  truncated: boolean;
  /** Names for the ids used by `contributors` / `allocations`, only for projects and tasks the caller may read. */
  projects: Record<string, { code: string; title: string }>;
  tasks: Record<string, WorkloadTaskDto>;
  members: MemberWorkloadDto[];
  totals: TotalsDto;
}

const SUM_KEYS = [
  'scheduledMinutes',
  'holidayMinutes',
  'leaveMinutes',
  'availableMinutes',
  'assignedMinutes',
  'unavailableEffortMinutes',
  'unestimatedTasks',
  'allocatedMinutes',
  'actualMinutes',
] as const;

type WeekLike = Record<(typeof SUM_KEYS)[number], number> & {
  conflict: boolean;
  unavailableReason: UnavailableReason | null;
};

function totalsOf(weeks: readonly WeekLike[]): TotalsDto {
  const t = Object.fromEntries(
    SUM_KEYS.map((k) => [k, weeks.reduce((s, w) => s + w[k], 0)]),
  ) as Record<(typeof SUM_KEYS)[number], number>;
  const state = loadState(t.assignedMinutes, t.availableMinutes);
  return {
    ...t,
    utilizationBp: utilizationBp(t.assignedMinutes, t.availableMinutes),
    allocationBp: utilizationBp(t.allocatedMinutes, t.availableMinutes),
    state,
    unavailableReason:
      state === 'unavailable'
        ? (weeks.find((w) => w.unavailableReason)?.unavailableReason ?? null)
        : null,
    conflictWeeks: weeks.filter((w) => w.conflict).length,
    scheduledWorkOnUnavailable: t.availableMinutes === 0 && t.assignedMinutes > 0,
  };
}

/**
 * Workload view (task 3.10): per person and week, available time, planned effort from open assigned tasks, dated
 * allocations and the actual time recorded in time entries. The formulas are in `capacity.math.ts`.
 */
@Injectable()
export class WorkloadService {
  constructor(private readonly projects: ProjectsService) {}

  async workload(actor: Actor, q: WorkloadQuery): Promise<WorkloadDto> {
    return this.projects.run(actor, async (tx) => {
      const org = await tx.organization.findUniqueOrThrow({
        where: { id: actor.organizationId },
        select: { timeZone: true },
      });
      const today = dayInZone(new Date(), org.timeZone);
      const from = q.from ?? (q.to ? weekStart(q.to) : weekStart(today));
      const to = q.to ?? (q.from ? addDays(weekStart(q.from), 6) : addDays(weekStart(today), 6));
      if (to < from || daysBetween(from, to) + 1 > MAX_WORKLOAD_DAYS) {
        throw unprocessable(
          CAPACITY_ERROR.INVALID,
          `The period must be 1 to ${MAX_WORKLOAD_DAYS} days`,
        );
      }

      const scope = await workloadScope(tx, actor);
      const people = await this.people(tx, actor, q, scope);
      const ids = people.members.map((m) => m.id);
      // Overdue work is carried forward only in a period that contains today.
      const carry = from <= today && today <= to;
      const data = await this.load(tx, actor, ids, from, to, carry ? today : null);

      const projectIds = new Set<string>([
        ...data.tasks.map((t) => t.projectId),
        ...data.allocations.map((a) => a.projectId),
      ]);
      const visible = await this.visibleProjects(tx, actor, [...projectIds]);

      const members: MemberWorkloadDto[] = people.members.map((m) => {
        const own = m.id === actor.membershipId;
        const cal = data.calendars.get(m.id) as MemberCalendar;
        const loads: TaskLoad[] = [];
        const items: (WorkItemDto & { projectId: string; due: string })[] = [];
        let unscheduled = { tasks: 0, unestimatedTasks: 0, minutes: 0 };
        for (const t of data.tasks.filter((x) => x.assigneeIds.includes(m.id))) {
          const minutes =
            t.estimate !== null ? assigneeShare(t.estimate, t.assigneeIds, m.id) : null;
          const planned = taskWindow(t.startDate, t.dueDate);
          const overdue = t.dueDate !== null && t.dueDate < today;
          items.push({
            taskId: t.id,
            projectId: t.projectId,
            minutes,
            overdue,
            scheduled: planned !== null,
            due: t.dueDate ?? '9999-12-31',
          });
          const window = planned && overdue && carry ? carryOverdue(planned, today) : planned;
          if (!window) {
            unscheduled = {
              tasks: unscheduled.tasks + 1,
              unestimatedTasks: unscheduled.unestimatedTasks + (minutes === null ? 1 : 0),
              minutes: unscheduled.minutes + (minutes ?? 0),
            };
            continue;
          }
          loads.push({ taskId: t.id, projectId: t.projectId, window, minutes });
        }
        const actual = new Map<string, number>();
        for (const a of data.actuals.filter((x) => x.membershipId === m.id))
          actual.set(a.day, a.minutes);
        const weeks = buildWeeks({
          cal,
          from,
          to,
          tasks: loads,
          allocations: data.allocations
            .filter((a) => a.membershipId === m.id)
            .map((a) => ({
              id: a.id,
              projectId: a.projectId,
              start: a.start,
              end: a.end,
              unit: a.unit,
              amount: a.amount,
            })),
          actualByDay: actual,
        });
        const shown = (projectId: string): boolean => own || visible.has(projectId);
        const dtoWeeks: WeekDto[] = weeks.map((w) => {
          const known = w.contributors.filter((c) => shown(c.projectId));
          const hidden = w.contributors
            .filter((c) => !shown(c.projectId))
            .reduce((s, c) => s + c.minutes, 0);
          const contributors: ContributorDto[] = known
            .slice(0, MAX_CONTRIBUTORS)
            .map((c) => ({ taskId: c.taskId, projectId: c.projectId, minutes: c.minutes }));
          if (hidden > 0) contributors.push({ taskId: null, projectId: null, minutes: hidden });
          const allocations: WeekDto['allocations'] = w.allocations
            .filter((a) => shown(a.projectId))
            .map((a) => ({
              allocationId: a.allocationId,
              projectId: a.projectId,
              minutes: a.minutes,
            }));
          const hiddenAlloc = w.allocations
            .filter((a) => !shown(a.projectId))
            .reduce((s, a) => s + a.minutes, 0);
          if (hiddenAlloc > 0)
            allocations.push({ allocationId: null, projectId: null, minutes: hiddenAlloc });
          return { ...w, contributors, allocations };
        });
        return {
          membershipId: m.id,
          displayName: m.displayName,
          departmentId: m.departmentId,
          totals: totalsOf(weeks),
          weeks: dtoWeeks,
          unscheduled,
          openTasks: items.length,
          overdueTasks: items.filter((x) => x.overdue).length,
          items: items
            .filter((x) => shown(x.projectId))
            .sort((a, b) => a.due.localeCompare(b.due) || a.taskId.localeCompare(b.taskId))
            .slice(0, MAX_ITEMS)
            .map(({ taskId, minutes, overdue, scheduled }) => ({
              taskId,
              minutes,
              overdue,
              scheduled,
            })),
        };
      });

      const used = new Set<string>();
      for (const m of members) {
        for (const x of m.items) used.add(x.taskId);
        for (const w of m.weeks) for (const c of w.contributors) if (c.taskId) used.add(c.taskId);
      }
      const tasks: WorkloadDto['tasks'] = {};
      for (const t of data.tasks) {
        if (!used.has(t.id)) continue;
        tasks[t.id] = {
          code: t.code,
          title: t.title,
          projectId: t.projectId,
          status: t.status,
          startDate: t.startDate,
          dueDate: t.dueDate,
          estimateMinutes: t.estimate,
          version: t.version,
          assigneeIds: t.assigneeIds,
        };
      }
      const projects: WorkloadDto['projects'] = {};
      for (const [id, p] of visible) projects[id] = p;
      const allWeeks = members.flatMap((m) => m.weeks);
      return {
        period: { from, to, timeZone: org.timeZone },
        generatedAt: new Date().toISOString(),
        truncated: people.truncated,
        projects,
        tasks,
        members,
        totals: totalsOf(allWeeks),
      };
    });
  }

  private async people(
    tx: Tx,
    actor: Actor,
    q: WorkloadQuery,
    scope: Awaited<ReturnType<typeof workloadScope>>,
  ) {
    let restrict: Set<string> | null = null;
    if (q.projectId) {
      const p = await tx.project.findFirst({
        where: { id: q.projectId, organizationId: actor.organizationId },
        select: {
          id: true,
          organizationId: true,
          workspaceId: true,
          departmentId: true,
          ownerMembershipId: true,
          visibility: true,
          deletedAt: true,
          members: { select: { membershipId: true } },
        },
      });
      const isMember = p?.members.some((m) => m.membershipId === actor.membershipId) ?? false;
      if (!p || !canReadProject(actor.principal, p, isMember)) throw forbidden();
      if (!can(actor.principal, 'workload.read', projectResource(p))) throw forbidden();
      restrict = new Set([p.ownerMembershipId, ...p.members.map((m) => m.membershipId)]);
    }
    const rows = await tx.membership.findMany({
      where: {
        organizationId: actor.organizationId,
        status: 'active',
        ...(q.membershipId ? { id: q.membershipId } : {}),
        ...(q.departmentId ? { departmentId: q.departmentId } : {}),
      },
      select: { id: true, departmentId: true, user: { select: { displayName: true } } },
    });
    if (q.membershipId && !rows.some((r) => scope.canSee(r)) && rows.length > 0) throw forbidden();
    const seen = rows
      .filter((r) => (restrict ? restrict.has(r.id) : true) && scope.canSee(r))
      .map((r) => ({ id: r.id, departmentId: r.departmentId, displayName: r.user.displayName }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));
    return {
      members: seen.slice(0, MAX_WORKLOAD_MEMBERS),
      truncated: seen.length > MAX_WORKLOAD_MEMBERS,
    };
  }

  private async visibleProjects(tx: Tx, actor: Actor, ids: string[]) {
    const out = new Map<string, { code: string; title: string }>();
    if (ids.length === 0) return out;
    const rows = await tx.project.findMany({
      where: { organizationId: actor.organizationId, id: { in: ids } },
      select: {
        id: true,
        code: true,
        title: true,
        organizationId: true,
        workspaceId: true,
        departmentId: true,
        ownerMembershipId: true,
        visibility: true,
        deletedAt: true,
        members: { where: { membershipId: actor.membershipId }, select: { id: true } },
      },
    });
    for (const r of rows) {
      if (canReadProject(actor.principal, r, r.members.length > 0))
        out.set(r.id, { code: r.code, title: r.title });
    }
    return out;
  }

  private async load(
    tx: Tx,
    actor: Actor,
    ids: string[],
    from: string,
    to: string,
    overdueBefore: string | null,
  ) {
    const orgId = actor.organizationId;
    const fromD = date(from);
    const toD = date(to);
    const [calendars, allocations, entries, assignees] = await Promise.all([
      loadCalendars(tx, orgId, ids, from, to),
      tx.allocation.findMany({
        where: {
          organizationId: orgId,
          membershipId: { in: ids },
          startDate: { lte: toD },
          endDate: { gte: fromD },
        },
      }),
      tx.timeEntry.groupBy({
        by: ['membershipId', 'workDate'],
        where: {
          organizationId: orgId,
          membershipId: { in: ids },
          status: 'recorded',
          workDate: { gte: fromD, lte: toD },
        },
        _sum: { durationMinutes: true },
      }),
      tx.taskAssignee.findMany({
        where: {
          organizationId: orgId,
          membershipId: { in: ids },
          task: {
            deletedAt: null,
            status: { notIn: ['completed', 'cancelled'] },
            OR: [
              { startDate: null, dueDate: null },
              { startDate: { lte: toD }, dueDate: { gte: fromD } },
              { startDate: null, dueDate: { gte: fromD, lte: toD } },
              { dueDate: null, startDate: { gte: fromD, lte: toD } },
              { dueDate: { gte: fromD, lte: toD } },
              ...(overdueBefore ? [{ dueDate: { lt: date(overdueBefore) } }] : []),
            ],
          },
        },
        select: {
          taskId: true,
          task: {
            select: {
              id: true,
              projectId: true,
              code: true,
              title: true,
              status: true,
              version: true,
              estimateMinutes: true,
              startDate: true,
              dueDate: true,
            },
          },
        },
      }),
    ]);
    const taskIds = [...new Set(assignees.map((a) => a.taskId))];
    const everyone = taskIds.length
      ? await tx.taskAssignee.findMany({
          where: { organizationId: orgId, taskId: { in: taskIds } },
          select: { taskId: true, membershipId: true },
        })
      : [];
    const byTask = new Map<string, string[]>();
    for (const a of everyone)
      byTask.set(a.taskId, [...(byTask.get(a.taskId) ?? []), a.membershipId]);
    const tasks = [...new Map(assignees.map((a) => [a.taskId, a.task])).values()].map((t) => ({
      id: t.id,
      projectId: t.projectId,
      code: t.code,
      title: t.title,
      status: t.status as string,
      version: t.version,
      estimate: t.estimateMinutes,
      startDate: t.startDate ? day(t.startDate) : null,
      dueDate: t.dueDate ? day(t.dueDate) : null,
      assigneeIds: byTask.get(t.id) ?? [],
    }));
    return {
      calendars,
      tasks,
      allocations: allocations.map((a) => ({
        id: a.id,
        membershipId: a.membershipId,
        projectId: a.projectId,
        start: day(a.startDate),
        end: day(a.endDate),
        unit: a.unit as 'minutes_per_week' | 'percent',
        amount: a.amount,
      })),
      actuals: entries.map((e) => ({
        membershipId: e.membershipId,
        day: day(e.workDate),
        minutes: e._sum.durationMinutes ?? 0,
      })),
    };
  }
}
