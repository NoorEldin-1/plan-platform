import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { can, type Permission } from '@plan/permissions';
import { EngineError } from '@plan/workflow-engine';
import { fromEngineError } from '../approvals/approvals.errors.js';
import { ApprovalsService } from '../approvals/index.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import {
  conflict,
  forbidden,
  notFound,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import { ProjectsService } from '../projects/index.js';
import { projectResource, type ProjectAccessRow } from '../projects/projects.access.js';
import { localDate } from '../time/time.zone.js';
import { authorize } from '../organizations/authz.js';
import { orgResource } from '@plan/permissions';
import { periodEnded, periodOf, shiftPeriod, type PeriodKind } from './timesheets.period.js';
import { TimesheetNotifier } from './timesheets.notify.js';
import { TIMESHEET_ERROR } from './timesheets.errors.js';
import {
  EDITABLE_STATUSES,
  type ExportQuery,
  type ListMineQuery,
  type ReopenBody,
  type ReviewQuery,
  type SubmitBody,
  type TimesheetStatus,
  type WithdrawBody,
} from './timesheets.schemas.js';
import { frozenEntries, lockTimesheet, snapshotJson, unlinkEntries } from './timesheets.store.js';

type Row = Awaited<ReturnType<Tx['timesheet']['findMany']>>[number];
type EntryRow = Awaited<ReturnType<Tx['timeEntry']['findMany']>>[number];

export interface MemberRef {
  membershipId: string;
  displayName: string | null;
}

export interface TimesheetDto {
  /** Null for a week nobody has submitted yet (nothing is stored until the first submit). */
  id: string | null;
  member: MemberRef;
  periodStart: string;
  periodEnd: string;
  status: TimesheetStatus;
  revision: number;
  version: number;
  /** Frozen at the last submission while the week is locked; the live sum otherwise. */
  totalMinutes: number;
  entryCount: number;
  submittedAt: string | null;
  decidedAt: string | null;
  decidedBy: MemberRef | null;
  approvalRequestId: string | null;
  /** Submitted or approved: the database refuses every change to the week's time. */
  locked: boolean;
}

export interface TimesheetEntryDto {
  id: string;
  projectId: string;
  projectCode: string | null;
  projectTitle: string | null;
  taskId: string | null;
  taskCode: string | null;
  workDate: string;
  durationMinutes: number;
  note: string | null;
}

export interface TimesheetEventDto {
  id: string;
  revision: number;
  kind: string;
  actor: MemberRef | null;
  reason: string | null;
  approvalRequestId: string | null;
  totalMinutes: number | null;
  entryCount: number | null;
  createdAt: string;
}

export interface TimesheetViewDto {
  timesheet: TimesheetDto;
  entries: TimesheetEntryDto[];
  /** Some entries belong to projects the caller may not see; the totals then only cover what is shown. */
  partial: boolean;
  /** Start dates of the neighbouring periods (for navigation). */
  navigation: { kind: PeriodKind; prev: string; next: string };
  /** What the caller may do with this timesheet right now (the API re-checks each action). */
  actions: { submit: boolean; withdraw: boolean; reopen: boolean };
  events: TimesheetEventDto[];
}

const dateOnly = (d: Date): string => d.toISOString().slice(0, 10);
const asDate = (d: string): Date => new Date(`${d}T00:00:00Z`);
const EXPORT_MAX_ROWS = 50_000;
const EXPORT_MAX_DAYS = 366;
const editable = (s: string): boolean => (EDITABLE_STATUSES as readonly string[]).includes(s);

/**
 * Timesheets (task 3.9). One weekly period (Monday..Sunday) per member.
 * - Submit freezes the week: it links the covered entries, snapshots them into the history, and opens an approval
 *   request (type `timesheet`). From then on the trigger `time_entries_period_lock` refuses every insert, update and
 *   void in the period, whoever writes.
 * - The member lock (`plan:time:<org>:<member>`, shared with the time service and the trigger) orders a submit and a
 *   concurrent entry write: the entry lands before the freeze or is refused after it.
 * - Changes requested / rejected / withdrawn unlock the week. An approved week stays locked until a manager REOPENS it
 *   with a reason (a correction); the approved state stays in the history and a resubmission is a new revision with a
 *   new approval request.
 */
@Injectable()
export class TimesheetsService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly approvals: ApprovalsService,
    private readonly notifier: TimesheetNotifier,
  ) {}

  // ---- settings ---------------------------------------------------------------------------------

  private async kindOf(tx: Tx, organizationId: string): Promise<PeriodKind> {
    const row = await tx.timesheetSettings.findFirst({ where: { organizationId } });
    return row?.periodKind === 'monthly' ? 'monthly' : 'weekly';
  }

  async getSettings(actor: Actor): Promise<{ period: PeriodKind; timeZone: string }> {
    return this.projects.run(actor, async (tx) => {
      const org = await tx.organization.findFirst({
        where: { id: actor.organizationId },
        select: { timeZone: true },
      });
      return {
        period: await this.kindOf(tx, actor.organizationId),
        timeZone: org?.timeZone ?? 'UTC',
      };
    });
  }

  /**
   * Weekly (Monday to Sunday) or calendar monthly. Switching is refused once any timesheet has been submitted, so a
   * member's periods are never of two kinds (the database also refuses overlapping submitted periods).
   */
  async setSettings(actor: Actor, period: PeriodKind): Promise<{ period: PeriodKind }> {
    authorize(actor.principal, 'admin.settings', orgResource(actor.organizationId));
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:timesheet-settings:${org}`}, 0))`;
      const current = await this.kindOf(tx, org);
      if (current !== period) {
        const used = await tx.timesheet.count({
          where: {
            organizationId: org,
            OR: [{ status: { not: 'open' } }, { revision: { gt: 0 } }],
          },
        });
        if (used > 0) {
          throw conflict(
            TIMESHEET_ERROR.PERIOD_IN_USE,
            'The period cannot change after timesheets were submitted',
          );
        }
      }
      await tx.timesheetSettings.upsert({
        where: { organizationId: org },
        create: {
          organizationId: org,
          periodKind: period,
          updatedByMembershipId: actor.membershipId,
        },
        update: { periodKind: period, updatedByMembershipId: actor.membershipId },
      });
      await recordChange(tx, actor, {
        operation: 'timesheet.settings',
        resourceType: 'timesheet_settings',
        resourceId: org,
        summary: { from: current, to: period },
      });
      return { period };
    });
  }

  // ---- helpers ----------------------------------------------------------------------------------

  private async lockMember(tx: Tx, organizationId: string, membershipId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:time:${organizationId}:${membershipId}`}, 0))`;
  }

  private async orgToday(tx: Tx, actor: Actor): Promise<string> {
    const org = await tx.organization.findFirst({
      where: { id: actor.organizationId },
      select: { timeZone: true },
    });
    return localDate(new Date(), org?.timeZone ?? 'UTC');
  }

  private async names(
    tx: Tx,
    actor: Actor,
    ids: (string | null)[],
  ): Promise<Map<string, string | null>> {
    const unique = [...new Set(ids.filter((x): x is string => x !== null))];
    if (unique.length === 0) return new Map();
    const rows = await tx.membership.findMany({
      where: { organizationId: actor.organizationId, id: { in: unique } },
      select: { id: true, user: { select: { displayName: true } } },
    });
    return new Map(rows.map((r) => [r.id, r.user.displayName]));
  }

  private ref(names: Map<string, string | null>, id: string): MemberRef {
    return { membershipId: id, displayName: names.get(id) ?? null };
  }

  private toDto(
    r: Row | null,
    names: Map<string, string | null>,
    fallback: { membershipId: string; periodStart: string; periodEnd: string },
    live: { total: number; count: number },
    visibleOnly = false,
  ): TimesheetDto {
    const membershipId = r?.membershipId ?? fallback.membershipId;
    const locked = r ? r.status === 'submitted' || r.status === 'approved' : false;
    // A reviewer's figures are the live ones over the entries they may see, never the frozen all-project totals.
    const frozen = locked && r && !visibleOnly;
    return {
      id: r?.id ?? null,
      member: this.ref(names, membershipId),
      periodStart: r ? dateOnly(r.periodStart) : fallback.periodStart,
      periodEnd: r ? dateOnly(r.periodEnd) : fallback.periodEnd,
      status: (r?.status ?? 'open') as TimesheetStatus,
      revision: r?.revision ?? 0,
      version: r?.version ?? 0,
      totalMinutes: frozen && r ? r.totalMinutes : live.total,
      entryCount: frozen && r ? r.entryCount : live.count,
      submittedAt: r?.submittedAt?.toISOString() ?? null,
      decidedAt: r?.decidedAt?.toISOString() ?? null,
      decidedBy: r?.decidedByMembershipId ? this.ref(names, r.decidedByMembershipId) : null,
      approvalRequestId: r?.approvalRequestId ?? null,
      locked,
    };
  }

  /** The member's recorded entries of the week (what a submit freezes). */
  private periodEntries(
    tx: Tx,
    organizationId: string,
    membershipId: string,
    start: string,
    end: string,
  ): Promise<EntryRow[]> {
    return tx.timeEntry.findMany({
      where: {
        organizationId,
        membershipId,
        status: 'recorded',
        workDate: { gte: asDate(start), lte: asDate(end) },
      },
      orderBy: [{ workDate: 'asc' }, { startedAt: 'asc' }, { id: 'asc' }],
    });
  }

  private async entryDtos(tx: Tx, actor: Actor, rows: EntryRow[]): Promise<TimesheetEntryDto[]> {
    const projectIds = [...new Set(rows.map((r) => r.projectId))];
    const taskIds = [...new Set(rows.map((r) => r.taskId).filter((x): x is string => x !== null))];
    const projects = projectIds.length
      ? await tx.project.findMany({
          where: { organizationId: actor.organizationId, id: { in: projectIds } },
          select: { id: true, code: true, title: true },
        })
      : [];
    const tasks = taskIds.length
      ? await tx.task.findMany({
          where: { organizationId: actor.organizationId, id: { in: taskIds } },
          select: { id: true, code: true },
        })
      : [];
    const pm = new Map(projects.map((p) => [p.id, p]));
    const tm = new Map(tasks.map((t) => [t.id, t.code]));
    return rows.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      projectCode: pm.get(r.projectId)?.code ?? null,
      projectTitle: pm.get(r.projectId)?.title ?? null,
      taskId: r.taskId,
      taskCode: r.taskId ? (tm.get(r.taskId) ?? null) : null,
      workDate: dateOnly(r.workDate),
      durationMinutes: r.durationMinutes ?? 0,
      note: r.note,
    }));
  }

  private async eventDtos(tx: Tx, actor: Actor, timesheetId: string): Promise<TimesheetEventDto[]> {
    const events = await tx.timesheetEvent.findMany({
      where: { organizationId: actor.organizationId, timesheetId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const names = await this.names(
      tx,
      actor,
      events.map((e) => e.actorMembershipId),
    );
    return events.map((e) => {
      const snap = (e.snapshot ?? null) as { totalMinutes?: number; entries?: unknown[] } | null;
      return {
        id: e.id,
        revision: e.revision,
        kind: e.kind,
        actor: e.actorMembershipId ? this.ref(names, e.actorMembershipId) : null,
        reason: e.reason,
        approvalRequestId: e.approvalRequestId,
        totalMinutes: snap?.totalMinutes ?? null,
        entryCount: Array.isArray(snap?.entries) ? snap.entries.length : null,
        createdAt: e.createdAt.toISOString(),
      };
    });
  }

  private async accessRows(
    tx: Tx,
    actor: Actor,
    ids: string[],
  ): Promise<Map<string, ProjectAccessRow>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.project.findMany({
      where: { organizationId: actor.organizationId, id: { in: ids } },
      select: {
        id: true,
        organizationId: true,
        workspaceId: true,
        departmentId: true,
        ownerMembershipId: true,
        visibility: true,
      },
    });
    return new Map(rows.map((r) => [r.id, r as ProjectAccessRow]));
  }

  private holds(actor: Actor, row: ProjectAccessRow | undefined, ...perms: Permission[]): boolean {
    if (!row) return false;
    const res = projectResource(row);
    return perms.some((p) => can(actor.principal, p, res));
  }

  private async view(
    tx: Tx,
    actor: Actor,
    row: Row | null,
    owner: { membershipId: string; periodStart: string; periodEnd: string; kind: PeriodKind },
    mode: 'own' | 'review',
  ): Promise<TimesheetViewDto> {
    const entries = await this.periodEntries(
      tx,
      actor.organizationId,
      owner.membershipId,
      owner.periodStart,
      owner.periodEnd,
    );
    let shown = entries;
    let partial = false;
    let canReopen = false;
    if (mode === 'review') {
      const access = await this.accessRows(tx, actor, [
        ...new Set(entries.map((e) => e.projectId)),
      ]);
      shown = entries.filter((e) =>
        this.holds(actor, access.get(e.projectId), 'timesheet.read', 'timesheet.approve'),
      );
      partial = shown.length !== entries.length;
      canReopen =
        entries.length > 0 &&
        row?.status === 'approved' &&
        owner.membershipId !== actor.membershipId &&
        entries.every((e) => this.holds(actor, access.get(e.projectId), 'timesheet.approve'));
    }
    const names = await this.names(tx, actor, [
      owner.membershipId,
      row?.decidedByMembershipId ?? null,
    ]);
    const live = {
      total: shown.reduce((n, e) => n + (e.durationMinutes ?? 0), 0),
      count: shown.length,
    };
    const dto = this.toDto(row, names, owner, live, mode === 'review');
    if (partial) {
      dto.totalMinutes = live.total;
      dto.entryCount = live.count;
    }
    const own = owner.membershipId === actor.membershipId;
    return {
      timesheet: dto,
      entries: await this.entryDtos(tx, actor, shown),
      partial,
      navigation: {
        kind: owner.kind,
        prev: shiftPeriod(owner.kind, owner.periodStart, -1),
        next: shiftPeriod(owner.kind, owner.periodStart, 1),
      },
      actions: {
        submit: own && editable(dto.status),
        withdraw: own && dto.status === 'submitted',
        reopen: canReopen,
      },
      // The frozen figures of a past submission cover every project: a partial viewer gets none of them.
      events: row
        ? (await this.eventDtos(tx, actor, row.id)).map((e) =>
            partial ? { ...e, totalMinutes: null, entryCount: null } : e,
          )
        : [],
    };
  }

  private findOwn(tx: Tx, actor: Actor, periodStart: string): Promise<Row | null> {
    return tx.timesheet.findFirst({
      where: {
        organizationId: actor.organizationId,
        membershipId: actor.membershipId,
        periodStart: asDate(periodStart),
      },
    });
  }

  /**
   * The caller's period that contains `date`: a real (submitted or decided) timesheet wins, whatever kind it was cut
   * with; otherwise the period of the organization's configured kind.
   */
  private async resolveOwn(
    tx: Tx,
    actor: Actor,
    date: string,
  ): Promise<{ row: Row | null; start: string; end: string; kind: PeriodKind }> {
    const real = await tx.timesheet.findFirst({
      where: {
        organizationId: actor.organizationId,
        membershipId: actor.membershipId,
        status: { not: 'open' },
        periodStart: { lte: asDate(date) },
        periodEnd: { gte: asDate(date) },
      },
    });
    if (real) {
      return {
        row: real,
        start: dateOnly(real.periodStart),
        end: dateOnly(real.periodEnd),
        kind: real.periodKind as PeriodKind,
      };
    }
    const kind = await this.kindOf(tx, actor.organizationId);
    const { start, end } = periodOf(kind, date);
    const row = await this.findOwn(tx, actor, start);
    return { row, start, end, kind };
  }

  private ownerOf(actor: Actor, p: { start: string; end: string; kind: PeriodKind }) {
    return {
      membershipId: actor.membershipId,
      periodStart: p.start,
      periodEnd: p.end,
      kind: p.kind,
    };
  }

  private ownerOfRow(r: Row) {
    return {
      membershipId: r.membershipId,
      periodStart: dateOnly(r.periodStart),
      periodEnd: dateOnly(r.periodEnd),
      kind: r.periodKind as PeriodKind,
    };
  }

  // ---- member -----------------------------------------------------------------------------------

  async period(actor: Actor, date: string): Promise<TimesheetViewDto> {
    return this.projects.run(actor, async (tx) => {
      const p = await this.resolveOwn(tx, actor, date);
      // A placeholder row cut with another kind (the organization switched) is not this period.
      const row =
        p.row && p.row.periodKind === p.kind && dateOnly(p.row.periodEnd) === p.end ? p.row : null;
      return this.view(tx, actor, row, this.ownerOf(actor, p), 'own');
    });
  }

  async listMine(actor: Actor, q: ListMineQuery): Promise<{ items: TimesheetDto[] }> {
    return this.projects.run(actor, async (tx) => {
      const rows = await tx.timesheet.findMany({
        where: {
          organizationId: actor.organizationId,
          membershipId: actor.membershipId,
          ...(q.from ? { periodEnd: { gte: asDate(q.from) } } : {}),
          ...(q.to ? { periodStart: { lte: asDate(q.to) } } : {}),
        },
        orderBy: [{ periodStart: 'desc' }, { id: 'asc' }],
        take: q.limit,
      });
      const names = await this.names(tx, actor, [
        actor.membershipId,
        ...rows.map((r) => r.decidedByMembershipId),
      ]);
      return {
        items: rows.map((r) =>
          this.toDto(
            r,
            names,
            {
              membershipId: actor.membershipId,
              periodStart: dateOnly(r.periodStart),
              periodEnd: dateOnly(r.periodEnd),
            },
            { total: r.totalMinutes, count: r.entryCount },
          ),
        ),
      };
    });
  }

  async submit(actor: Actor, date: string, body: SubmitBody): Promise<TimesheetViewDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      // Same lock as every entry write (service and trigger): the entry lands before the freeze, or is refused.
      await this.lockMember(tx, org, actor.membershipId);
      const p = await this.resolveOwn(tx, actor, date);
      const periodStart = p.start;
      const orgZone =
        (await tx.organization.findFirst({ where: { id: org }, select: { timeZone: true } }))
          ?.timeZone ?? 'UTC';
      if (periodStart > localDate(new Date(), orgZone)) {
        throw unprocessable(
          TIMESHEET_ERROR.FUTURE_PERIOD,
          'A period that has not started cannot be submitted',
        );
      }
      const zones = await tx.timeEntry.findMany({
        where: {
          organizationId: org,
          membershipId: actor.membershipId,
          status: 'recorded',
          workDate: { gte: asDate(periodStart), lte: asDate(p.end) },
        },
        select: { timeZone: true },
        distinct: ['timeZone'],
      });
      if (!periodEnded(p.end, new Date(), [orgZone, ...zones.map((z) => z.timeZone)])) {
        throw unprocessable(
          TIMESHEET_ERROR.NOT_ENDED,
          'A period can be submitted once it has ended',
          { periodEnd: p.end },
        );
      }
      await tx.$executeRaw`
        INSERT INTO timesheets (organization_id, membership_id, period_start, period_end, period_kind)
        VALUES (${org}::uuid, ${actor.membershipId}::uuid, ${periodStart}::date, ${p.end}::date, ${p.kind})
        ON CONFLICT (organization_id, membership_id, period_start) DO UPDATE
          SET period_end = EXCLUDED.period_end, period_kind = EXCLUDED.period_kind
          WHERE timesheets.revision = 0 AND timesheets.status = 'open'`;
      const found = await this.findOwn(tx, actor, periodStart);
      const locked = found ? await lockTimesheet(tx, org, found.id) : null;
      if (!found || !locked) throw notFound('Timesheet');
      if (new Date(locked.periodEnd).toISOString().slice(0, 10) !== p.end) {
        // A row kept from another period kind (withdrawn before the switch): never reuse it.
        throw conflict(
          TIMESHEET_ERROR.PERIOD_IN_USE,
          'This period overlaps a timesheet of another period kind',
          { timesheetId: locked.id },
        );
      }
      if (!editable(locked.status)) {
        throw conflict(
          TIMESHEET_ERROR.ALREADY_SUBMITTED,
          locked.status === 'approved'
            ? 'The timesheet is already approved'
            : 'The timesheet is already submitted',
          { status: locked.status, timesheetId: locked.id },
        );
      }

      const running = await tx.timeEntry.findFirst({
        where: {
          organizationId: org,
          membershipId: actor.membershipId,
          status: 'running',
          workDate: { gte: asDate(periodStart), lte: asDate(p.end) },
        },
        select: { id: true },
      });
      if (running) {
        throw conflict(
          TIMESHEET_ERROR.TIMER_RUNNING,
          'Stop your running timer before submitting this week',
          { entryId: running.id },
        );
      }
      const entries = await this.periodEntries(tx, org, actor.membershipId, periodStart, p.end);
      if (entries.length === 0) {
        throw unprocessable(TIMESHEET_ERROR.EMPTY, 'There is no recorded time in this period');
      }
      const flagged = entries.filter((e) => e.needsReview);
      if (flagged.length > 0) {
        throw unprocessable(
          TIMESHEET_ERROR.NEEDS_REVIEW,
          'Review the flagged entries before submitting',
          { entryIds: flagged.map((e) => e.id) },
        );
      }
      const policies = await tx.approvalTemplate.count({
        where: {
          organizationId: org,
          resourceType: 'timesheet',
          archivedAt: null,
          ...(body.templateKey ? { key: body.templateKey } : {}),
        },
      });
      if (policies === 0) {
        throw unprocessable(
          TIMESHEET_ERROR.NO_POLICY,
          'No approval template for timesheets is configured; ask an administrator',
        );
      }

      const total = entries.reduce((n, e) => n + (e.durationMinutes ?? 0), 0);
      const revision = locked.revision + 1;
      const res = await tx.timesheet.updateMany({
        where: { id: locked.id, organizationId: org, status: { in: [...EDITABLE_STATUSES] } },
        data: {
          status: 'submitted',
          revision,
          totalMinutes: total,
          entryCount: entries.length,
          submittedAt: new Date(),
          decidedAt: null,
          decidedByMembershipId: null,
        },
      });
      if (res.count !== 1) throw staleVersion('Timesheet');
      await tx.timeEntry.updateMany({
        where: { id: { in: entries.map((e) => e.id) }, organizationId: org },
        data: { timesheetId: locked.id },
      });
      const frozen = await frozenEntries(tx, org, locked.id);
      await tx.timesheetEvent.create({
        data: {
          organizationId: org,
          timesheetId: locked.id,
          revision,
          kind: 'submitted',
          actorMembershipId: actor.membershipId,
          snapshot: snapshotJson(frozen, total),
        },
      });
      let requestId: string;
      try {
        requestId = await this.approvals.submitInTx(tx, actor, {
          ...(body.templateKey ? { templateKey: body.templateKey } : {}),
          resourceType: 'timesheet',
          resourceId: locked.id,
          resourceRevision: revision,
          data: {},
        });
      } catch (e) {
        throw e instanceof EngineError ? fromEngineError(e) : e;
      }
      await tx.timesheet.updateMany({
        where: { id: locked.id, organizationId: org },
        data: { approvalRequestId: requestId },
      });
      await recordChange(tx, actor, {
        operation: 'timesheet.submit',
        resourceType: 'timesheet',
        resourceId: locked.id,
        summary: {
          periodStart,
          revision,
          totalMinutes: total,
          entryCount: entries.length,
          requestId,
        },
      });
      const fresh = await this.findOwn(tx, actor, periodStart);
      return this.view(tx, actor, fresh, this.ownerOf(actor, p), 'own');
    });
  }

  async withdraw(actor: Actor, id: string, body: WithdrawBody): Promise<TimesheetViewDto> {
    return this.projects.run(actor, async (tx) => {
      const row = await tx.timesheet.findFirst({
        where: { id, organizationId: actor.organizationId, membershipId: actor.membershipId },
      });
      if (!row) throw notFound('Timesheet');
      if (row.status !== 'submitted' || !row.approvalRequestId) {
        throw conflict(
          TIMESHEET_ERROR.NOT_SUBMITTED,
          'Only a submitted timesheet can be withdrawn',
          { status: row.status },
        );
      }
      try {
        // The approval hook gives the week back (status open, entries unlinked) inside this transaction.
        await this.approvals.cancelInTx(tx, actor, row.approvalRequestId, body.reason ?? null);
      } catch (e) {
        throw e instanceof EngineError ? fromEngineError(e) : e;
      }
      await recordChange(tx, actor, {
        operation: 'timesheet.withdraw',
        resourceType: 'timesheet',
        resourceId: id,
        summary: { reason: body.reason ?? null, revision: row.revision },
      });
      const fresh = await tx.timesheet.findFirstOrThrow({
        where: { id, organizationId: actor.organizationId },
      });
      return this.view(tx, actor, fresh, this.ownerOfRow(fresh), 'own');
    });
  }

  // ---- review -----------------------------------------------------------------------------------

  /**
   * Timesheets (other than never-submitted ones) that have recorded time on at least one project the caller may
   * review. Visibility is decided BEFORE paging (the SQL only sees the visible projects), and every figure covers
   * only entries on those projects: nothing about hidden projects leaks through counts or minutes.
   */
  async review(actor: Actor, q: ReviewQuery): Promise<{ items: TimesheetDto[] }> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      const all = await tx.project.findMany({
        where: { organizationId: org },
        select: {
          id: true,
          organizationId: true,
          workspaceId: true,
          departmentId: true,
          ownerMembershipId: true,
          visibility: true,
        },
      });
      const visibleIds = all
        .filter((p) =>
          this.holds(actor, p as ProjectAccessRow, 'timesheet.read', 'timesheet.approve'),
        )
        .map((p) => p.id);
      if (visibleIds.length === 0) return { items: [] };
      const rows = await tx.$queryRaw<{ id: string; minutes: number; entries: number }[]>`
        SELECT t.id, SUM(e.duration_minutes)::int AS minutes, COUNT(*)::int AS entries
        FROM timesheets t
        JOIN time_entries e ON e.organization_id = t.organization_id AND e.membership_id = t.membership_id
          AND e.work_date BETWEEN t.period_start AND t.period_end AND e.status = 'recorded'
        WHERE t.organization_id = ${org}::uuid
          AND e.project_id = ANY(${visibleIds}::uuid[])
          AND (${q.status ?? null}::text IS NULL AND t.status <> 'open' OR t.status = ${q.status ?? null}::text)
          AND (${q.membershipId ?? null}::uuid IS NULL OR t.membership_id = ${q.membershipId ?? null}::uuid)
          AND (${q.from ?? null}::date IS NULL OR t.period_end >= ${q.from ?? null}::date)
          AND (${q.to ?? null}::date IS NULL OR t.period_start <= ${q.to ?? null}::date)
        GROUP BY t.id, t.period_start
        ORDER BY t.period_start DESC, t.id
        LIMIT ${q.limit}`;
      if (rows.length === 0) return { items: [] };
      const sheets = await tx.timesheet.findMany({
        where: { organizationId: org, id: { in: rows.map((r) => r.id) } },
      });
      const byId = new Map(sheets.map((t) => [t.id, t]));
      const names = await this.names(
        tx,
        actor,
        sheets.flatMap((r) => [r.membershipId, r.decidedByMembershipId]),
      );
      return {
        items: rows.flatMap((v) => {
          const r = byId.get(v.id);
          if (!r) return [];
          const o = this.ownerOfRow(r);
          return [this.toDto(r, names, o, { total: v.minutes, count: v.entries }, true)];
        }),
      };
    });
  }

  async get(actor: Actor, id: string): Promise<TimesheetViewDto> {
    return this.projects.run(actor, async (tx) => {
      const row = await tx.timesheet.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!row) throw notFound('Timesheet');
      const owner = this.ownerOfRow(row);
      if (row.membershipId === actor.membershipId) {
        return this.view(tx, actor, row, owner, 'own');
      }
      const view = await this.view(tx, actor, row, owner, 'review');
      // Somebody else's week is visible only through at least one project the caller reviews.
      if (view.entries.length === 0) throw notFound('Timesheet');
      return view;
    });
  }

  /**
   * Correction of an approved week. Needs `timesheet.approve` on EVERY project the week touches, never your own week,
   * and a reason. The approved state is kept in the history; the entries are unlocked and a resubmission is a new
   * revision with a new approval request.
   */
  async reopen(actor: Actor, id: string, body: ReopenBody): Promise<TimesheetViewDto> {
    return this.projects.run(actor, async (tx) => {
      const org = actor.organizationId;
      const probe = await tx.timesheet.findFirst({ where: { id, organizationId: org } });
      if (!probe) throw notFound('Timesheet');
      // Same lock order as an entry write and a submit: member advisory lock, then the timesheet row.
      await this.lockMember(tx, org, probe.membershipId);
      const t = await lockTimesheet(tx, org, id);
      if (!t) throw notFound('Timesheet');
      const owner = this.ownerOfRow(probe);
      const entries = await this.periodEntries(
        tx,
        org,
        t.membershipId,
        owner.periodStart,
        owner.periodEnd,
      );
      const access = await this.accessRows(tx, actor, [
        ...new Set(entries.map((e) => e.projectId)),
      ]);
      const sees = entries.some((e) =>
        this.holds(actor, access.get(e.projectId), 'timesheet.read', 'timesheet.approve'),
      );
      if (!sees) throw notFound('Timesheet');
      if (t.membershipId === actor.membershipId) {
        throw forbidden('You cannot reopen your own timesheet');
      }
      if (!entries.every((e) => this.holds(actor, access.get(e.projectId), 'timesheet.approve'))) {
        throw forbidden();
      }
      if (t.status !== 'approved') {
        throw conflict(
          TIMESHEET_ERROR.NOT_APPROVED,
          'Only an approved timesheet can be reopened for correction',
          { status: t.status },
        );
      }
      if (body.expectedVersion !== undefined && body.expectedVersion !== t.version) {
        throw staleVersion('Timesheet');
      }
      const frozen = await frozenEntries(tx, org, id);
      const total = frozen.reduce((n, e) => n + e.durationMinutes, 0);
      const res = await tx.timesheet.updateMany({
        where: { id, organizationId: org, status: 'approved' },
        data: { status: 'reopened', decidedAt: null, decidedByMembershipId: null },
      });
      if (res.count !== 1) {
        throw conflict(TIMESHEET_ERROR.NOT_APPROVED, 'The timesheet is no longer approved');
      }
      await unlinkEntries(tx, org, id);
      await tx.timesheetEvent.create({
        data: {
          organizationId: org,
          timesheetId: id,
          revision: t.revision,
          kind: 'reopened',
          actorMembershipId: actor.membershipId,
          reason: body.reason,
          snapshot: snapshotJson(frozen, total),
        },
      });
      await recordChange(tx, actor, {
        operation: 'timesheet.reopen',
        resourceType: 'timesheet',
        resourceId: id,
        summary: {
          reason: body.reason,
          revision: t.revision,
          previousTotalMinutes: total,
          memberId: t.membershipId,
        },
      });
      const fresh = await tx.timesheet.findFirstOrThrow({ where: { id, organizationId: org } });
      await this.notifier.notifyMember(tx, actor, {
        timesheetId: id,
        membershipId: t.membershipId,
        periodStart: owner.periodStart,
        periodEnd: owner.periodEnd,
        revision: t.revision,
        kind: 'reopened',
        reason: body.reason,
      });
      return this.view(tx, actor, fresh, owner, 'review');
    });
  }

  // ---- export -----------------------------------------------------------------------------------

  /**
   * CSV of APPROVED timesheets whose period lies inside [from, to]. Authorization is evaluated on every download: the
   * caller needs `timesheet.export` on the project of each row, and only those rows are written.
   */
  async exportCsv(actor: Actor, q: ExportQuery): Promise<{ csv: string; rows: number }> {
    const days = (asDate(q.to).getTime() - asDate(q.from).getTime()) / 86_400_000;
    if (days < 0 || days > EXPORT_MAX_DAYS) {
      throw unprocessable(
        TIMESHEET_ERROR.RANGE,
        `The range must be between 1 and ${EXPORT_MAX_DAYS} days`,
      );
    }
    return this.projects.run(actor, async (tx) => {
      const sheets = await tx.timesheet.findMany({
        where: {
          organizationId: actor.organizationId,
          status: 'approved',
          periodStart: { gte: asDate(q.from) },
          periodEnd: { lte: asDate(q.to) },
          ...(q.membershipId ? { membershipId: q.membershipId } : {}),
        },
        orderBy: [{ periodStart: 'asc' }, { membershipId: 'asc' }],
      });
      const entries = sheets.length
        ? await tx.timeEntry.findMany({
            where: {
              organizationId: actor.organizationId,
              timesheetId: { in: sheets.map((s) => s.id) },
              status: 'recorded',
            },
            orderBy: [{ workDate: 'asc' }, { startedAt: 'asc' }, { id: 'asc' }],
            take: EXPORT_MAX_ROWS + 1,
          })
        : [];
      const access = await this.accessRows(tx, actor, [
        ...new Set(entries.map((e) => e.projectId)),
      ]);
      const allowed = entries.filter((e) =>
        this.holds(actor, access.get(e.projectId), 'timesheet.export'),
      );
      if (allowed.length > EXPORT_MAX_ROWS) {
        throw unprocessable(
          TIMESHEET_ERROR.RANGE,
          'The export is too large; narrow the date range',
        );
      }
      const dtos = await this.entryDtos(tx, actor, allowed);
      const byId = new Map(dtos.map((d) => [d.id, d]));
      const sheetOf = new Map(sheets.map((s) => [s.id, s]));
      const names = await this.names(
        tx,
        actor,
        sheets.map((s) => s.membershipId),
      );
      const lines: string[][] = [
        [
          'Member',
          'Period start',
          'Period end',
          'Work date',
          'Project code',
          'Project',
          'Task',
          'Minutes',
          'Hours',
          'Note',
        ],
      ];
      for (const e of allowed) {
        const s = sheetOf.get(e.timesheetId as string);
        const d = byId.get(e.id);
        if (!s || !d) continue;
        lines.push([
          names.get(s.membershipId) ?? s.membershipId,
          dateOnly(s.periodStart),
          dateOnly(s.periodEnd),
          d.workDate,
          d.projectCode ?? '',
          d.projectTitle ?? '',
          d.taskCode ?? '',
          String(d.durationMinutes),
          (d.durationMinutes / 60).toFixed(2),
          d.note ?? '',
        ]);
      }
      await recordChange(tx, actor, {
        operation: 'timesheet.export',
        resourceType: 'timesheet',
        resourceId: null,
        summary: { from: q.from, to: q.to, rows: allowed.length, timesheets: sheets.length },
      });
      return { csv: lines.map(csvLine).join('\r\n') + '\r\n', rows: allowed.length };
    });
  }
}

/** One CSV record; a cell a spreadsheet would run as a formula is neutralised with a leading quote. */
function csvLine(cells: string[]): string {
  return cells
    .map((raw) => {
      const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    })
    .join(',');
}
