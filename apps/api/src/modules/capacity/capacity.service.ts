import {
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EngineError } from '@plan/workflow-engine';
import type { PrismaClient, Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import type { Actor } from '../organizations/actor.js';
import { authorize, departmentResource } from '../organizations/authz.js';
import { DB } from '../../database/database.module.js';
import { recordChange, recordDenied } from '../organizations/audit.js';
import {
  conflict,
  forbidden,
  notFound,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import { ProjectsService, projectResource } from '../projects/index.js';
import { fromEngineError } from '../approvals/approvals.errors.js';
import { ApprovalsService } from '../approvals/index.js';
import { LEAVE_RESOURCE } from './capacity.leave.hook.js';
import { workloadScope, type MemberRef } from './capacity.scope.js';
import type {
  CancelLeaveBody,
  DecideLeaveBody,
  RequestLeaveBody,
  CreateAllocationBody,
  CreateAssignmentBody,
  CreateHolidayBody,
  CreateLeaveBody,
  CreateScheduleBody,
  ListAllocationsQuery,
  ListAssignmentsQuery,
  ListHolidaysQuery,
  ListLeaveQuery,
  UpdateAllocationBody,
  UpdateScheduleBody,
} from './capacity.schemas.js';

export const CAPACITY_ERROR = {
  DEFAULT_PROTECTED: 'SCHEDULE_IS_DEFAULT',
  IN_USE: 'SCHEDULE_IN_USE',
  DUPLICATE: 'CAPACITY_DUPLICATE',
  INVALID: 'CAPACITY_INVALID',
  LEAVE_APPROVAL_NOT_CONFIGURED: 'LEAVE_APPROVAL_NOT_CONFIGURED',
  LEAVE_NOT_PENDING: 'LEAVE_NOT_PENDING',
  LEAVE_NOT_CANCELLABLE: 'LEAVE_NOT_CANCELLABLE',
  LEAVE_SELF_RECORD: 'LEAVE_SELF_RECORD',
} as const;

const day = (d: Date): string => d.toISOString().slice(0, 10);
const date = (s: string): Date => new Date(`${s}T00:00:00Z`);
const isUnique = (e: unknown): boolean =>
  (e as { code?: string })?.code === 'P2002' ||
  /23505|unique constraint/i.test(String((e as Error)?.message));

type ScheduleRow = Awaited<ReturnType<Tx['workSchedule']['findMany']>>[number];
type LeaveRow = Awaited<ReturnType<Tx['leaveEntry']['findMany']>>[number];
type AllocationRow = Awaited<ReturnType<Tx['allocation']['findMany']>>[number];

export const scheduleDto = (r: ScheduleRow) => ({
  id: r.id,
  name: r.name,
  timeZone: r.timeZone,
  days: r.days as {
    weekday: number;
    startMinute: number;
    endMinute: number;
    breakMinutes: number;
  }[],
  isDefault: r.isDefault,
  version: r.version,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});
export type ScheduleDto = ReturnType<typeof scheduleDto>;

const leaveDto = (r: LeaveRow) => ({
  id: r.id,
  membershipId: r.membershipId,
  startDate: day(r.startDate),
  endDate: day(r.endDate),
  kind: r.kind as 'annual' | 'sick' | 'unpaid' | 'other',
  minutesPerDay: r.minutesPerDay,
  note: r.note,
  status: r.status as 'pending' | 'approved' | 'rejected' | 'cancelled',
  source: r.source as 'requested' | 'recorded',
  approvalRequestId: r.approvalRequestId,
  decidedAt: r.decidedAt?.toISOString() ?? null,
  decisionNote: r.decisionNote,
  version: r.version,
});
const allocationDto = (r: AllocationRow) => ({
  id: r.id,
  membershipId: r.membershipId,
  projectId: r.projectId,
  startDate: day(r.startDate),
  endDate: day(r.endDate),
  unit: r.unit as 'minutes_per_week' | 'percent',
  amount: r.amount,
  note: r.note,
  version: r.version,
});

/**
 * Schedules, holidays, leave and allocations (task 3.10). Organization-wide configuration (schedules, holidays) needs
 * `workload.manage` on the organization; per-person data (assignments, leave) needs it on the person's department;
 * allocations need it on the project. Reading is limited to what `workloadScope` lets the caller see.
 */
@Injectable()
export class CapacityService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly projects: ProjectsService,
    private readonly approvals: ApprovalsService,
  ) {}

  private manageOrg(actor: Actor): void {
    authorize(actor.principal, 'workload.manage', orgResource(actor.organizationId));
  }

  private async member(tx: Tx, actor: Actor, id: string): Promise<MemberRef> {
    const m = await tx.membership.findFirst({
      where: { id, organizationId: actor.organizationId },
      select: { id: true, departmentId: true },
    });
    if (!m) throw notFound('Member');
    return m;
  }

  private async manageMember(tx: Tx, actor: Actor, id: string): Promise<MemberRef> {
    const m = await this.member(tx, actor, id);
    authorize(
      actor.principal,
      'workload.manage',
      departmentResource(actor.organizationId, m.departmentId),
    );
    return m;
  }

  private async requireSee(tx: Tx, actor: Actor, id: string): Promise<MemberRef> {
    const m = await this.member(tx, actor, id);
    if (!(await workloadScope(tx, actor)).canSee(m)) throw forbidden();
    return m;
  }

  private async visibleIds(tx: Tx, actor: Actor, only?: string): Promise<string[]> {
    if (only) return [(await this.requireSee(tx, actor, only)).id];
    const scope = await workloadScope(tx, actor);
    const all = await tx.membership.findMany({
      where: { organizationId: actor.organizationId },
      select: { id: true, departmentId: true },
    });
    return all.filter((m) => scope.canSee(m)).map((m) => m.id);
  }

  // ---- schedules ---------------------------------------------------------------------------------

  async listSchedules(actor: Actor): Promise<{ items: ScheduleDto[] }> {
    return this.projects.run(actor, async (tx) => {
      const rows = await tx.workSchedule.findMany({
        where: { organizationId: actor.organizationId },
        orderBy: [{ isDefault: 'desc' }, { name: 'asc' }, { id: 'asc' }],
      });
      return { items: rows.map(scheduleDto) };
    });
  }

  async createSchedule(actor: Actor, body: CreateScheduleBody): Promise<ScheduleDto> {
    this.manageOrg(actor);
    try {
      return await this.projects.run(actor, async (tx) => {
        if (body.isDefault) {
          await tx.workSchedule.updateMany({
            where: { organizationId: actor.organizationId, isDefault: true },
            data: { isDefault: false },
          });
        }
        const row = await tx.workSchedule.create({
          data: {
            organizationId: actor.organizationId,
            name: body.name,
            timeZone: body.timeZone,
            days: body.days,
            isDefault: body.isDefault,
          },
        });
        await recordChange(tx, actor, {
          operation: 'capacity.schedule.create',
          resourceType: 'work_schedule',
          resourceId: row.id,
          summary: { name: row.name, timeZone: row.timeZone, isDefault: row.isDefault },
        });
        return scheduleDto(row);
      });
    } catch (e) {
      if (isUnique(e))
        throw conflict(CAPACITY_ERROR.DUPLICATE, 'A schedule with that name already exists');
      throw e;
    }
  }

  async updateSchedule(actor: Actor, id: string, body: UpdateScheduleBody): Promise<ScheduleDto> {
    this.manageOrg(actor);
    try {
      return await this.projects.run(actor, async (tx) => {
        const cur = await tx.workSchedule.findFirst({
          where: { id, organizationId: actor.organizationId },
        });
        if (!cur) throw notFound('Schedule');
        if (cur.isDefault && body.isDefault === false) {
          throw conflict(
            CAPACITY_ERROR.DEFAULT_PROTECTED,
            'Make another schedule the default instead',
          );
        }
        if (body.isDefault) {
          await tx.workSchedule.updateMany({
            where: { organizationId: actor.organizationId, isDefault: true, id: { not: id } },
            data: { isDefault: false },
          });
        }
        const res = await tx.workSchedule.updateMany({
          where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
          data: {
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.timeZone !== undefined ? { timeZone: body.timeZone } : {}),
            ...(body.days !== undefined ? { days: body.days } : {}),
            ...(body.isDefault !== undefined ? { isDefault: body.isDefault } : {}),
          },
        });
        if (res.count === 0) throw staleVersion('Schedule');
        const row = await tx.workSchedule.findFirstOrThrow({
          where: { id, organizationId: actor.organizationId },
        });
        await recordChange(tx, actor, {
          operation: 'capacity.schedule.update',
          resourceType: 'work_schedule',
          resourceId: id,
          summary: { version: row.version, timeZone: row.timeZone, isDefault: row.isDefault },
        });
        return scheduleDto(row);
      });
    } catch (e) {
      if (isUnique(e))
        throw conflict(CAPACITY_ERROR.DUPLICATE, 'A schedule with that name already exists');
      throw e;
    }
  }

  async deleteSchedule(actor: Actor, id: string): Promise<void> {
    this.manageOrg(actor);
    await this.projects.run(actor, async (tx) => {
      const cur = await tx.workSchedule.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!cur) throw notFound('Schedule');
      if (cur.isDefault)
        throw conflict(CAPACITY_ERROR.DEFAULT_PROTECTED, 'The default schedule cannot be deleted');
      const used = await tx.scheduleAssignment.count({
        where: { organizationId: actor.organizationId, scheduleId: id },
      });
      if (used > 0)
        throw conflict(CAPACITY_ERROR.IN_USE, 'Members are assigned to this schedule', {
          assignments: used,
        });
      await tx.holiday.deleteMany({
        where: { organizationId: actor.organizationId, scheduleId: id },
      });
      await tx.workSchedule.delete({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'capacity.schedule.delete',
        resourceType: 'work_schedule',
        resourceId: id,
        summary: { name: cur.name },
      });
    });
  }

  // ---- assignments -------------------------------------------------------------------------------

  async listAssignments(actor: Actor, q: ListAssignmentsQuery) {
    return this.projects.run(actor, async (tx) => {
      const ids = await this.visibleIds(tx, actor, q.membershipId);
      const rows = await tx.scheduleAssignment.findMany({
        where: { organizationId: actor.organizationId, membershipId: { in: ids } },
        orderBy: [{ membershipId: 'asc' }, { effectiveFrom: 'asc' }],
      });
      return {
        items: rows.map((r) => ({
          id: r.id,
          membershipId: r.membershipId,
          scheduleId: r.scheduleId,
          effectiveFrom: day(r.effectiveFrom),
        })),
      };
    });
  }

  async createAssignment(actor: Actor, body: CreateAssignmentBody) {
    try {
      return await this.projects.run(actor, async (tx) => {
        await this.manageMember(tx, actor, body.membershipId);
        const s = await tx.workSchedule.findFirst({
          where: { id: body.scheduleId, organizationId: actor.organizationId },
        });
        if (!s) throw notFound('Schedule');
        const row = await tx.scheduleAssignment.create({
          data: {
            organizationId: actor.organizationId,
            membershipId: body.membershipId,
            scheduleId: body.scheduleId,
            effectiveFrom: date(body.effectiveFrom),
            createdByMembershipId: actor.membershipId,
          },
        });
        await recordChange(tx, actor, {
          operation: 'capacity.assignment.create',
          resourceType: 'schedule_assignment',
          resourceId: row.id,
          summary: {
            membershipId: body.membershipId,
            scheduleId: body.scheduleId,
            effectiveFrom: body.effectiveFrom,
          },
        });
        return {
          id: row.id,
          membershipId: row.membershipId,
          scheduleId: row.scheduleId,
          effectiveFrom: body.effectiveFrom,
        };
      });
    } catch (e) {
      if (isUnique(e))
        throw conflict(
          CAPACITY_ERROR.DUPLICATE,
          'The member already has an assignment from that date',
        );
      throw e;
    }
  }

  async deleteAssignment(actor: Actor, id: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const row = await tx.scheduleAssignment.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!row) throw notFound('Assignment');
      await this.manageMember(tx, actor, row.membershipId);
      await tx.scheduleAssignment.delete({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'capacity.assignment.delete',
        resourceType: 'schedule_assignment',
        resourceId: id,
        summary: { membershipId: row.membershipId },
      });
    });
  }

  // ---- holidays ----------------------------------------------------------------------------------

  async listHolidays(actor: Actor, q: ListHolidaysQuery) {
    return this.projects.run(actor, async (tx) => {
      const rows = await tx.holiday.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(q.from || q.to
            ? {
                holidayDate: {
                  ...(q.from ? { gte: date(q.from) } : {}),
                  ...(q.to ? { lte: date(q.to) } : {}),
                },
              }
            : {}),
        },
        orderBy: [{ holidayDate: 'asc' }, { id: 'asc' }],
        take: 1000,
      });
      return {
        items: rows.map((r) => ({
          id: r.id,
          date: day(r.holidayDate),
          name: r.name,
          scheduleId: r.scheduleId,
        })),
      };
    });
  }

  async createHoliday(actor: Actor, body: CreateHolidayBody) {
    this.manageOrg(actor);
    try {
      return await this.projects.run(actor, async (tx) => {
        if (body.scheduleId) {
          const s = await tx.workSchedule.findFirst({
            where: { id: body.scheduleId, organizationId: actor.organizationId },
          });
          if (!s) throw notFound('Schedule');
        }
        const row = await tx.holiday.create({
          data: {
            organizationId: actor.organizationId,
            scheduleId: body.scheduleId ?? null,
            holidayDate: date(body.date),
            name: body.name,
            createdByMembershipId: actor.membershipId,
          },
        });
        await recordChange(tx, actor, {
          operation: 'capacity.holiday.create',
          resourceType: 'holiday',
          resourceId: row.id,
          summary: { date: body.date, name: body.name, scheduleId: body.scheduleId ?? null },
        });
        return { id: row.id, date: body.date, name: row.name, scheduleId: row.scheduleId };
      });
    } catch (e) {
      if (isUnique(e))
        throw conflict(CAPACITY_ERROR.DUPLICATE, 'There is already a holiday on that day');
      throw e;
    }
  }

  async deleteHoliday(actor: Actor, id: string): Promise<void> {
    this.manageOrg(actor);
    await this.projects.run(actor, async (tx) => {
      const row = await tx.holiday.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!row) throw notFound('Holiday');
      await tx.holiday.delete({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'capacity.holiday.delete',
        resourceType: 'holiday',
        resourceId: id,
        summary: { date: day(row.holidayDate), name: row.name },
      });
    });
  }

  // ---- leave -------------------------------------------------------------------------------------

  async listLeave(actor: Actor, q: ListLeaveQuery) {
    return this.projects.run(actor, async (tx) => {
      const ids = q.mine ? [actor.membershipId] : await this.visibleIds(tx, actor, q.membershipId);
      // Requests waiting on this actor as the engine-assigned approver stay visible without workload scope.
      const assigned =
        q.mine || q.membershipId
          ? []
          : await tx.approvalStepApprover.findMany({
              where: {
                organizationId: actor.organizationId,
                membershipId: actor.membershipId,
                status: 'pending',
                step: { status: 'active' },
                request: { resourceType: 'leave_request' },
              },
              select: { requestId: true },
            });
      const assignedIds = assigned.map((a) => a.requestId);
      const rows = await tx.leaveEntry.findMany({
        where: {
          organizationId: actor.organizationId,
          OR: [
            { membershipId: { in: ids } },
            ...(assignedIds.length ? [{ approvalRequestId: { in: assignedIds } }] : []),
          ],
          ...(q.status ? { status: q.status } : {}),
          ...(q.from ? { endDate: { gte: date(q.from) } } : {}),
          ...(q.to ? { startDate: { lte: date(q.to) } } : {}),
        },
        orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
        take: 500,
      });
      return { items: rows.map(leaveDto) };
    });
  }

  /** Records leave that is approved already, for somebody else: one's own leave is always a request. */
  async createLeave(actor: Actor, body: CreateLeaveBody) {
    return this.projects.run(actor, async (tx) => {
      await this.manageMember(tx, actor, body.membershipId);
      if (body.membershipId === actor.membershipId) {
        await recordDenied(this.db, actor, {
          operation: 'capacity.leave.create',
          resourceType: 'leave_entry',
          resourceId: null,
          summary: { code: CAPACITY_ERROR.LEAVE_SELF_RECORD, membershipId: body.membershipId },
        });
        throw new ForbiddenException({
          code: CAPACITY_ERROR.LEAVE_SELF_RECORD,
          message: 'Request leave instead: somebody else approves it',
        });
      }
      if (Date.parse(body.endDate) - Date.parse(body.startDate) > 366 * 86_400_000) {
        throw unprocessable(CAPACITY_ERROR.INVALID, 'Leave can span at most 366 days');
      }
      const row = await tx.leaveEntry.create({
        data: {
          organizationId: actor.organizationId,
          membershipId: body.membershipId,
          startDate: date(body.startDate),
          endDate: date(body.endDate),
          kind: body.kind,
          minutesPerDay: body.minutesPerDay ?? null,
          note: body.note ?? null,
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'capacity.leave.create',
        resourceType: 'leave_entry',
        resourceId: row.id,
        summary: {
          membershipId: row.membershipId,
          startDate: body.startDate,
          endDate: body.endDate,
          kind: body.kind,
        },
      });
      return leaveDto(row);
    });
  }

  /**
   * A member asks for leave. It is pending (and reduces nothing) until the approval engine approves it; the engine
   * decides who approves through the organization's `leave_request` template.
   */
  async requestLeave(actor: Actor, body: RequestLeaveBody) {
    return this.projects.run(actor, async (tx) => {
      if (Date.parse(body.endDate) - Date.parse(body.startDate) > 366 * 86_400_000) {
        throw unprocessable(CAPACITY_ERROR.INVALID, 'Leave can span at most 366 days');
      }
      const row = await tx.leaveEntry.create({
        data: {
          organizationId: actor.organizationId,
          membershipId: actor.membershipId,
          startDate: date(body.startDate),
          endDate: date(body.endDate),
          kind: body.kind,
          minutesPerDay: body.minutesPerDay ?? null,
          note: body.note ?? null,
          status: 'pending',
          source: 'requested',
          createdByMembershipId: actor.membershipId,
        },
      });
      // organizations created before the leave template existed (or restored from a backup) get it now; an archived
      // template counts as present, so a deliberate deactivation still refuses below
      await tx.$executeRaw`SELECT plan_ensure_leave_template(${actor.organizationId}::uuid)`;
      let requestId: string;
      try {
        requestId = await this.approvals.submitInTx(tx, actor, {
          resourceType: LEAVE_RESOURCE,
          resourceId: row.id,
          resourceRevision: 1,
          data: {
            kind: row.kind,
            membershipId: row.membershipId,
            startDate: body.startDate,
            endDate: body.endDate,
          },
        });
      } catch (e) {
        if (
          e instanceof NotFoundException &&
          (e.getResponse() as { code?: string }).code === 'TEMPLATE_NOT_FOUND'
        ) {
          throw unprocessable(
            CAPACITY_ERROR.LEAVE_APPROVAL_NOT_CONFIGURED,
            'No approval template is configured for leave requests. Ask an administrator to create one.',
          );
        }
        if (e instanceof HttpException) throw e;
        throw e instanceof EngineError ? fromEngineError(e) : e;
      }
      // Still pending (not auto-decided inside the submission): remember which request holds the decision.
      await tx.leaveEntry.updateMany({
        where: {
          id: row.id,
          organizationId: actor.organizationId,
          status: 'pending',
          approvalRequestId: null,
        },
        data: { approvalRequestId: requestId },
      });
      await recordChange(tx, actor, {
        operation: 'capacity.leave.request',
        resourceType: 'leave_entry',
        resourceId: row.id,
        summary: {
          membershipId: row.membershipId,
          startDate: body.startDate,
          endDate: body.endDate,
          kind: body.kind,
          approvalRequestId: requestId,
        },
      });
      return leaveDto(
        await tx.leaveEntry.findFirstOrThrow({
          where: { id: row.id, organizationId: actor.organizationId },
        }),
      );
    });
  }

  /** Approve or reject a pending request through the approval engine (it checks the approver, separation of duties and delegation). */
  async decideLeave(actor: Actor, id: string, body: DecideLeaveBody) {
    const cur = await this.projects.run(actor, async (tx) => {
      const leave = await tx.leaveEntry.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!leave) throw notFound('Leave');
      // The engine authorizes the decision itself. An approver it assigned (for example the requester's manager,
      // who holds no workload permission) may decide; everybody else must at least see the person.
      const assigned = leave.approvalRequestId
        ? await tx.approvalStepApprover.findFirst({
            where: {
              organizationId: actor.organizationId,
              requestId: leave.approvalRequestId,
              membershipId: actor.membershipId,
              status: 'pending',
              step: { status: 'active' },
            },
            select: { id: true },
          })
        : null;
      if (!assigned) await this.requireSee(tx, actor, leave.membershipId);
      return leave;
    });
    if (cur.status !== 'pending' || !cur.approvalRequestId) {
      throw conflict(CAPACITY_ERROR.LEAVE_NOT_PENDING, 'The leave request is not pending');
    }
    await this.approvals.decide(actor, cur.approvalRequestId, {
      decision: body.decision,
      ...(body.reason ? { reason: body.reason } : {}),
      resourceRevision: 1,
    });
    return this.projects.run(actor, async (tx) =>
      leaveDto(
        await tx.leaveEntry.findFirstOrThrow({
          where: { id, organizationId: actor.organizationId },
        }),
      ),
    );
  }

  /**
   * Cancels leave. A manager of the person can cancel pending or approved leave; the member can withdraw their own
   * pending request. A pending request is cancelled through the engine (so it cannot be approved afterwards); if it
   * was decided meanwhile the engine answers 409 and nothing changes.
   */
  async cancelLeave(actor: Actor, id: string, body: CancelLeaveBody) {
    return this.projects.run(actor, async (tx) => {
      const cur = await tx.leaveEntry.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!cur) throw notFound('Leave');
      const own = cur.membershipId === actor.membershipId && cur.status === 'pending';
      if (!own) await this.manageMember(tx, actor, cur.membershipId);
      if (cur.version !== body.expectedVersion) throw staleVersion('Leave');
      if (cur.status !== 'pending' && cur.status !== 'approved') {
        throw conflict(CAPACITY_ERROR.LEAVE_NOT_CANCELLABLE, `Leave is already ${cur.status}`);
      }
      if (cur.status === 'pending' && cur.approvalRequestId) {
        await this.approvals.cancelInTx(tx, actor, cur.approvalRequestId, null);
      } else {
        const res = await tx.leaveEntry.updateMany({
          where: {
            id,
            organizationId: actor.organizationId,
            version: body.expectedVersion,
            status: { in: ['pending', 'approved'] },
          },
          data: { status: 'cancelled', decidedAt: new Date() },
        });
        if (res.count === 0) throw staleVersion('Leave');
      }
      const row = await tx.leaveEntry.findFirstOrThrow({
        where: { id, organizationId: actor.organizationId },
      });
      await recordChange(tx, actor, {
        operation: 'capacity.leave.cancel',
        resourceType: 'leave_entry',
        resourceId: id,
        summary: { membershipId: row.membershipId },
      });
      return leaveDto(row);
    });
  }

  // ---- allocations -------------------------------------------------------------------------------

  async listAllocations(actor: Actor, q: ListAllocationsQuery) {
    return this.projects.run(actor, async (tx) => {
      if (q.projectId) await this.projects.loadReadable(tx, actor, q.projectId);
      const ids = await this.visibleIds(tx, actor, q.membershipId);
      const rows = await tx.allocation.findMany({
        where: {
          organizationId: actor.organizationId,
          membershipId: { in: ids },
          ...(q.projectId ? { projectId: q.projectId } : {}),
          ...(q.from ? { endDate: { gte: date(q.from) } } : {}),
          ...(q.to ? { startDate: { lte: date(q.to) } } : {}),
        },
        orderBy: [{ startDate: 'asc' }, { id: 'asc' }],
        take: 500,
      });
      return { items: rows.map(allocationDto) };
    });
  }

  async createAllocation(actor: Actor, body: CreateAllocationBody) {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, body.projectId);
      authorize(actor.principal, 'workload.manage', projectResource(project));
      await this.member(tx, actor, body.membershipId);
      const row = await tx.allocation.create({
        data: {
          organizationId: actor.organizationId,
          membershipId: body.membershipId,
          projectId: body.projectId,
          startDate: date(body.startDate),
          endDate: date(body.endDate),
          unit: body.unit,
          amount: body.amount,
          note: body.note ?? null,
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'capacity.allocation.create',
        resourceType: 'allocation',
        resourceId: row.id,
        summary: {
          membershipId: row.membershipId,
          projectId: row.projectId,
          unit: row.unit,
          amount: row.amount,
        },
      });
      return allocationDto(row);
    });
  }

  private async loadAllocation(tx: Tx, actor: Actor, id: string): Promise<AllocationRow> {
    const cur = await tx.allocation.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!cur) throw notFound('Allocation');
    const project = await this.projects.loadReadable(tx, actor, cur.projectId);
    authorize(actor.principal, 'workload.manage', projectResource(project));
    return cur;
  }

  async updateAllocation(actor: Actor, id: string, body: UpdateAllocationBody) {
    return this.projects.run(actor, async (tx) => {
      const cur = await this.loadAllocation(tx, actor, id);
      const unit = body.unit ?? cur.unit;
      const amount = body.amount ?? cur.amount;
      const start = body.startDate ?? day(cur.startDate);
      const end = body.endDate ?? day(cur.endDate);
      if ((unit === 'percent' && amount > 100) || start > end) {
        throw unprocessable(
          CAPACITY_ERROR.INVALID,
          'percent is 1-100 and endDate is not before startDate',
        );
      }
      const res = await tx.allocation.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: {
          unit,
          amount,
          startDate: date(start),
          endDate: date(end),
          ...(body.note !== undefined ? { note: body.note } : {}),
        },
      });
      if (res.count === 0) throw staleVersion('Allocation');
      const row = await tx.allocation.findFirstOrThrow({
        where: { id, organizationId: actor.organizationId },
      });
      await recordChange(tx, actor, {
        operation: 'capacity.allocation.update',
        resourceType: 'allocation',
        resourceId: id,
        summary: { unit, amount, startDate: start, endDate: end },
      });
      return allocationDto(row);
    });
  }

  async deleteAllocation(actor: Actor, id: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      await this.loadAllocation(tx, actor, id);
      await tx.allocation.delete({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'capacity.allocation.delete',
        resourceType: 'allocation',
        resourceId: id,
        summary: {},
      });
    });
  }
}
