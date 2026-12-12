import { Injectable } from '@nestjs/common';
import type { Prisma, Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { conflict, notFound, staleVersion, unprocessable } from '../organizations/errors.js';
import { localDate } from './time.zone.js';
import { assertPeriodsOpen, isPeriodLockedViolation, periodLocked } from './time.locks.js';
import { ProjectsService } from '../projects/index.js';
import {
  FUTURE_TOLERANCE_MS,
  MAX_ENTRY_MINUTES,
  type CorrectEntryBody,
  type ListEntriesQuery,
  type ManualEntryBody,
  type StartTimerBody,
  type StopTimerBody,
  type VoidEntryBody,
} from './time.schemas.js';

export const TIME_ERROR = {
  TIMER_RUNNING: 'TIMER_ALREADY_RUNNING',
  NO_TIMER: 'NO_RUNNING_TIMER',
  OVERLAP: 'TIME_OVERLAP',
  LOCKED: 'TIME_ENTRY_LOCKED',
  FUTURE: 'TIME_IN_FUTURE',
  NOT_TIMER: 'TIME_ENTRY_NOT_A_TIMER',
  VOIDED: 'TIME_ENTRY_VOIDED',
  TARGET: 'TIME_TARGET_INVALID',
  PERIOD_LOCKED: 'TIMESHEET_PERIOD_LOCKED',
} as const;

type Row = Awaited<ReturnType<Tx['timeEntry']['findMany']>>[number];
type RevisionRow = Awaited<ReturnType<Tx['timeEntryRevision']['findMany']>>[number];

export interface TimeEntryDto {
  id: string;
  membershipId: string;
  projectId: string;
  taskId: string | null;
  source: 'timer' | 'manual';
  status: 'running' | 'recorded' | 'voided';
  startedAt: string | null;
  endedAt: string | null;
  durationMinutes: number | null;
  workDate: string;
  timeZone: string;
  note: string | null;
  /** A timer ran past a day: the real duration is kept and the member should review it (a correction clears this). */
  needsReview: boolean;
  /** What was first captured; never changes. */
  original: { startedAt: string | null; endedAt: string | null; durationMinutes: number | null };
  /** The current values differ from the original capture. */
  corrected: boolean;
  /** Linked to a timesheet (task 3.9): locked for standard edits. */
  timesheetId: string | null;
  locked: boolean;
  revision: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface TimeEntryRevisionDto {
  revision: number;
  kind: string;
  reason: string | null;
  before: unknown;
  after: unknown;
  actorMembershipId: string;
  createdAt: string;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const dateOnly = (d: Date): string => d.toISOString().slice(0, 10);
const minutesBetween = (a: Date, b: Date): number =>
  Math.ceil((b.getTime() - a.getTime()) / 60_000);

function snapshot(r: Row): Prisma.InputJsonObject {
  return {
    projectId: r.projectId,
    taskId: r.taskId,
    status: r.status,
    startedAt: iso(r.startedAt),
    endedAt: iso(r.endedAt),
    durationMinutes: r.durationMinutes,
    workDate: dateOnly(r.workDate),
    note: r.note,
    needsReview: r.needsReview,
  };
}

/**
 * Time tracking (task 3.8). Rules:
 * - one live timer per member per organization: decided by a partial unique index; an advisory lock per member makes
 *   the common race a clean 409 and the index is the backstop;
 * - stop is idempotent (a second stop returns the stopped entry);
 * - the original capture stays in `original*`; every correction / void is an append-only revision with a mandatory reason;
 * - overlap policy: a member's own non-voided intervals may not overlap (409 TIME_OVERLAP); date-only entries have no interval;
 * - timestamps are UTC, the entry also stores the IANA zone and the calendar `workDate` in that zone;
 * - an entry linked to a timesheet (3.9) is locked for standard edits, and no entry can be written in a submitted or
 *   approved period (checked here for a clean 409; the `time_entries_period_lock` trigger is the authority).
 */
@Injectable()
export class TimeService {
  constructor(private readonly projects: ProjectsService) {}

  // ---- helpers ----------------------------------------------------------------------------------

  /** The tenant transaction; the period-lock trigger of a submitted / approved timesheet becomes a clean 409. */
  private async run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.projects.run(actor, fn);
    } catch (e) {
      if (isPeriodLockedViolation(e)) throw periodLocked();
      throw e;
    }
  }

  /** Time of this member on any of these calendar dates is frozen by a submitted or approved timesheet. */
  private assertOpenPeriods(tx: Tx, actor: Actor, dates: readonly string[]): Promise<void> {
    return assertPeriodsOpen(tx, actor.organizationId, actor.membershipId, dates);
  }

  private async lockMember(tx: Tx, actor: Actor): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:time:${actor.organizationId}:${actor.membershipId}`}, 0))`;
  }

  private async now(tx: Tx): Promise<Date> {
    const [r] = await tx.$queryRaw<
      { now: Date }[]
    >`SELECT date_trunc('milliseconds', clock_timestamp()) AS now`;
    return (r as { now: Date }).now;
  }

  private async zoneOf(tx: Tx, actor: Actor, requested?: string): Promise<string> {
    if (requested) return requested;
    const org = await tx.organization.findFirst({
      where: { id: actor.organizationId },
      select: { timeZone: true },
    });
    return org?.timeZone ?? 'UTC';
  }

  /** Resolves the project (and task) the time is logged against; the caller needs `timesheet.log` there. */
  private async resolveTarget(
    tx: Tx,
    actor: Actor,
    t: { taskId?: string | undefined; projectId?: string | undefined },
  ): Promise<{ projectId: string; taskId: string | null }> {
    let projectId = t.projectId;
    let taskId: string | null = null;
    if (t.taskId) {
      const task = await tx.task.findFirst({
        where: { id: t.taskId, organizationId: actor.organizationId, deletedAt: null },
        select: { id: true, projectId: true },
      });
      if (!task) throw notFound('Task');
      if (projectId && projectId !== task.projectId) {
        throw unprocessable(TIME_ERROR.TARGET, 'The task does not belong to that project');
      }
      projectId = task.projectId;
      taskId = task.id;
    }
    if (!projectId) throw unprocessable(TIME_ERROR.TARGET, 'taskId or projectId is required');
    await this.projects.loadWritable(tx, actor, projectId, 'timesheet.log');
    return { projectId, taskId };
  }

  /**
   * Keeps `tasks.actual_minutes` equal to the sum of the task's recorded entries, inside the caller's transaction.
   * The task row is locked first (ids sorted: no deadlocks), so concurrent stops / corrections on one task serialize
   * and each recomputation sees the other's committed rows.
   */
  private async syncTaskMinutes(tx: Tx, actor: Actor, ids: (string | null)[]): Promise<void> {
    const unique = [...new Set(ids.filter((x): x is string => x !== null))].sort();
    for (const taskId of unique) {
      // NO KEY UPDATE: the foreign-key check of a time entry insert holds FOR KEY SHARE on the task, and two such
      // transactions taking FOR UPDATE would deadlock on each other. NO KEY UPDATE still serializes the roll-ups.
      await tx.$executeRaw`SELECT 1 FROM tasks WHERE id = ${taskId}::uuid AND organization_id = ${actor.organizationId}::uuid FOR NO KEY UPDATE`;
      // Only write when the total changed: an unchanged roll-up must not touch the row (no needless lock or write).
      await tx.$executeRaw`
        UPDATE tasks SET actual_minutes = s.total
        FROM (SELECT COALESCE(SUM(duration_minutes), 0)::int AS total FROM time_entries
              WHERE organization_id = ${actor.organizationId}::uuid AND task_id = ${taskId}::uuid AND status = 'recorded') s
        WHERE tasks.id = ${taskId}::uuid AND tasks.organization_id = ${actor.organizationId}::uuid
          AND tasks.actual_minutes IS DISTINCT FROM s.total`;
    }
  }

  private async runningOf(tx: Tx, actor: Actor): Promise<Row | null> {
    return tx.timeEntry.findFirst({
      where: {
        organizationId: actor.organizationId,
        membershipId: actor.membershipId,
        status: 'running',
      },
    });
  }

  /** Overlap policy: the member's own non-voided intervals (a running timer counts up to `now`) may not overlap. */
  private async assertNoOverlap(
    tx: Tx,
    actor: Actor,
    start: Date,
    end: Date,
    now: Date,
    exceptId: string | null,
  ): Promise<void> {
    const hit = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM time_entries
      WHERE organization_id = ${actor.organizationId}::uuid
        AND membership_id = ${actor.membershipId}::uuid
        AND status <> 'voided' AND started_at IS NOT NULL
        AND (${exceptId}::uuid IS NULL OR id <> ${exceptId}::uuid)
        AND started_at < ${end}::timestamptz
        AND COALESCE(ended_at, ${now}::timestamptz) > ${start}::timestamptz
      LIMIT 1`;
    if (hit[0]) {
      throw conflict(TIME_ERROR.OVERLAP, 'The interval overlaps another of your time entries', {
        entryId: hit[0].id,
      });
    }
  }

  private assertNotFuture(end: Date, now: Date): void {
    if (end.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
      throw unprocessable(TIME_ERROR.FUTURE, 'Time cannot be logged in the future');
    }
  }

  private toDto(r: Row): TimeEntryDto {
    const changed =
      (r.originalStartedAt?.getTime() ?? null) !== (r.startedAt?.getTime() ?? null) ||
      (r.originalEndedAt?.getTime() ?? null) !== (r.endedAt?.getTime() ?? null) ||
      r.originalDurationMinutes !== r.durationMinutes;
    return {
      id: r.id,
      membershipId: r.membershipId,
      projectId: r.projectId,
      taskId: r.taskId,
      source: r.source as TimeEntryDto['source'],
      status: r.status as TimeEntryDto['status'],
      startedAt: iso(r.startedAt),
      endedAt: iso(r.endedAt),
      durationMinutes: r.durationMinutes,
      workDate: dateOnly(r.workDate),
      timeZone: r.timeZone,
      note: r.note,
      needsReview: r.needsReview,
      original: {
        startedAt: iso(r.originalStartedAt),
        endedAt: iso(r.originalEndedAt),
        durationMinutes: r.originalDurationMinutes,
      },
      corrected: r.status !== 'running' && changed,
      timesheetId: r.timesheetId,
      locked: r.timesheetId !== null,
      revision: r.revision,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  private async addRevision(
    tx: Tx,
    actor: Actor,
    entry: Row,
    kind: 'captured' | 'correction' | 'void',
    before: Prisma.InputJsonObject | null,
    reason: string | null,
  ): Promise<void> {
    await tx.timeEntryRevision.create({
      data: {
        organizationId: actor.organizationId,
        entryId: entry.id,
        revision: entry.revision,
        kind,
        ...(before ? { before } : {}),
        after: snapshot(entry),
        reason,
        actorMembershipId: actor.membershipId,
      },
    });
  }

  /** Loads the caller's own entry; anybody else's does not exist for them. */
  private async loadOwn(tx: Tx, actor: Actor, id: string): Promise<Row> {
    const row = await tx.timeEntry.findFirst({
      where: { id, organizationId: actor.organizationId, membershipId: actor.membershipId },
    });
    if (!row) throw notFound('Time entry');
    return row;
  }

  // ---- reads ------------------------------------------------------------------------------------

  async current(actor: Actor): Promise<{ entry: TimeEntryDto | null }> {
    return this.run(actor, async (tx) => {
      const row = await this.runningOf(tx, actor);
      return { entry: row ? this.toDto(row) : null };
    });
  }

  async list(actor: Actor, q: ListEntriesQuery): Promise<{ items: TimeEntryDto[] }> {
    return this.run(actor, async (tx) => {
      const rows = await tx.timeEntry.findMany({
        where: {
          organizationId: actor.organizationId,
          membershipId: actor.membershipId,
          ...(q.projectId ? { projectId: q.projectId } : {}),
          ...(q.taskId ? { taskId: q.taskId } : {}),
          ...(q.from || q.to
            ? {
                workDate: {
                  ...(q.from ? { gte: new Date(`${q.from}T00:00:00Z`) } : {}),
                  ...(q.to ? { lte: new Date(`${q.to}T00:00:00Z`) } : {}),
                },
              }
            : {}),
        },
        orderBy: [{ workDate: 'desc' }, { startedAt: 'desc' }, { id: 'asc' }],
        take: q.limit,
      });
      return { items: rows.map((r) => this.toDto(r)) };
    });
  }

  async get(
    actor: Actor,
    id: string,
  ): Promise<{ entry: TimeEntryDto; revisions: TimeEntryRevisionDto[] }> {
    return this.run(actor, async (tx) => {
      const row = await this.loadOwn(tx, actor, id);
      const revs = await tx.timeEntryRevision.findMany({
        where: { organizationId: actor.organizationId, entryId: id },
        orderBy: { revision: 'asc' },
      });
      return {
        entry: this.toDto(row),
        revisions: revs.map((r: RevisionRow) => ({
          revision: r.revision,
          kind: r.kind,
          reason: r.reason,
          before: r.before,
          after: r.after,
          actorMembershipId: r.actorMembershipId,
          createdAt: r.createdAt.toISOString(),
        })),
      };
    });
  }

  // ---- timer ------------------------------------------------------------------------------------

  async start(actor: Actor, body: StartTimerBody): Promise<TimeEntryDto> {
    try {
      return await this.run(actor, async (tx) => {
        const target = await this.resolveTarget(tx, actor, body);
        await this.lockMember(tx, actor);
        const running = await this.runningOf(tx, actor);
        if (running) throw this.alreadyRunning(running);
        const now = await this.now(tx);
        await this.assertNoOverlap(tx, actor, now, now, now, null);
        const timeZone = await this.zoneOf(tx, actor, body.timeZone);
        await this.assertOpenPeriods(tx, actor, [localDate(now, timeZone)]);
        const row = await tx.timeEntry.create({
          data: {
            organizationId: actor.organizationId,
            membershipId: actor.membershipId,
            ...target,
            source: 'timer',
            status: 'running',
            startedAt: now,
            originalStartedAt: now,
            workDate: new Date(`${localDate(now, timeZone)}T00:00:00Z`),
            timeZone,
            note: body.note ?? null,
          },
        });
        await this.addRevision(tx, actor, row, 'captured', null, null);
        await recordChange(tx, actor, {
          operation: 'time.start',
          resourceType: 'time_entry',
          resourceId: row.id,
          summary: { projectId: row.projectId, taskId: row.taskId },
        });
        return this.toDto(row);
      });
    } catch (e) {
      // The partial unique index is the authority: a racing start that slipped past the lock lands here.
      if ((e as { code?: string }).code === 'P2002') {
        const running = await this.run(actor, (tx) => this.runningOf(tx, actor));
        if (running) throw this.alreadyRunning(running);
      }
      throw e;
    }
  }

  private alreadyRunning(running: Row) {
    return conflict(TIME_ERROR.TIMER_RUNNING, 'You already have a running timer', {
      entryId: running.id,
      taskId: running.taskId,
      projectId: running.projectId,
      startedAt: iso(running.startedAt),
    });
  }

  /** Idempotent: stopping an already stopped timer returns it unchanged (`alreadyStopped`). */
  async stop(
    actor: Actor,
    body: StopTimerBody,
  ): Promise<{ entry: TimeEntryDto; alreadyStopped: boolean }> {
    return this.run(actor, async (tx) => {
      await this.lockMember(tx, actor);
      let row: Row | null;
      if (body.entryId) {
        row = await this.loadOwn(tx, actor, body.entryId);
        if (row.source !== 'timer') {
          throw conflict(TIME_ERROR.NOT_TIMER, 'Only a timer can be stopped');
        }
        if (row.status === 'voided') throw conflict(TIME_ERROR.VOIDED, 'The entry was voided');
        if (row.status === 'recorded') return { entry: this.toDto(row), alreadyStopped: true };
      } else {
        row = await this.runningOf(tx, actor);
        if (!row) {
          throw notFound('Running timer');
        }
      }
      await this.assertOpenPeriods(tx, actor, [dateOnly(row.workDate)]);
      const now = await this.now(tx);
      const start = row.startedAt as Date;
      const end = now.getTime() > start.getTime() ? now : new Date(start.getTime() + 1);
      // At least one minute. A timer left running past a day keeps its real duration and is flagged for review.
      const minutes = Math.max(1, minutesBetween(start, end));
      const endedAt = end;
      const before = snapshot(row);
      const updated = await tx.timeEntry.update({
        where: { id: row.id },
        data: {
          status: 'recorded',
          endedAt,
          durationMinutes: minutes,
          originalEndedAt: endedAt,
          originalDurationMinutes: minutes,
          needsReview: minutes > MAX_ENTRY_MINUTES,
          revision: { increment: 1 },
          ...(body.note !== undefined ? { note: body.note } : {}),
        },
      });
      await this.addRevision(tx, actor, updated, 'captured', before, null);
      await this.syncTaskMinutes(tx, actor, [updated.taskId]);
      await recordChange(tx, actor, {
        operation: 'time.stop',
        resourceType: 'time_entry',
        resourceId: updated.id,
        summary: { durationMinutes: minutes },
      });
      return { entry: this.toDto(updated), alreadyStopped: false };
    });
  }

  // ---- manual entries ---------------------------------------------------------------------------

  async createManual(actor: Actor, body: ManualEntryBody): Promise<TimeEntryDto> {
    return this.run(actor, async (tx) => {
      const target = await this.resolveTarget(tx, actor, body);
      await this.lockMember(tx, actor);
      const now = await this.now(tx);
      const timeZone = await this.zoneOf(tx, actor, body.timeZone);
      let startedAt: Date | null = null;
      let endedAt: Date | null = null;
      let minutes: number;
      let workDate: string;
      if (body.startedAt && body.endedAt) {
        startedAt = body.startedAt;
        endedAt = body.endedAt;
        if (endedAt <= startedAt) {
          throw unprocessable(TIME_ERROR.TARGET, 'endedAt must be after startedAt');
        }
        minutes = minutesBetween(startedAt, endedAt);
        if (minutes > MAX_ENTRY_MINUTES) {
          throw unprocessable(TIME_ERROR.TARGET, 'An entry cannot be longer than 24 hours');
        }
        this.assertNotFuture(endedAt, now);
        await this.assertNoOverlap(tx, actor, startedAt, endedAt, now, null);
        workDate = localDate(startedAt, timeZone);
      } else {
        minutes = body.durationMinutes as number;
        workDate = body.workDate as string;
        this.assertNotFuture(new Date(`${workDate}T00:00:00Z`), now);
      }
      await this.assertOpenPeriods(tx, actor, [workDate]);
      const row = await tx.timeEntry.create({
        data: {
          organizationId: actor.organizationId,
          membershipId: actor.membershipId,
          ...target,
          source: 'manual',
          status: 'recorded',
          startedAt,
          endedAt,
          durationMinutes: minutes,
          originalStartedAt: startedAt,
          originalEndedAt: endedAt,
          originalDurationMinutes: minutes,
          workDate: new Date(`${workDate}T00:00:00Z`),
          timeZone,
          note: body.note ?? null,
        },
      });
      await this.addRevision(tx, actor, row, 'captured', null, null);
      await this.syncTaskMinutes(tx, actor, [row.taskId]);
      await recordChange(tx, actor, {
        operation: 'time.manual',
        resourceType: 'time_entry',
        resourceId: row.id,
        summary: { projectId: row.projectId, taskId: row.taskId, durationMinutes: minutes },
      });
      return this.toDto(row);
    });
  }

  // ---- corrections ------------------------------------------------------------------------------

  private assertEditable(row: Row): void {
    if (row.status === 'voided') throw conflict(TIME_ERROR.VOIDED, 'The entry was voided');
    if (row.status === 'running') {
      throw conflict(TIME_ERROR.NO_TIMER, 'Stop the timer before correcting it');
    }
    if (row.timesheetId) {
      throw conflict(TIME_ERROR.LOCKED, 'The entry belongs to a timesheet and is locked');
    }
  }

  async correct(actor: Actor, id: string, body: CorrectEntryBody): Promise<TimeEntryDto> {
    return this.run(actor, async (tx) => {
      await this.lockMember(tx, actor);
      const row = await this.loadOwn(tx, actor, id);
      this.assertEditable(row);
      const now = await this.now(tx);
      let target = { projectId: row.projectId, taskId: row.taskId };
      if (body.taskId !== undefined || body.projectId !== undefined) {
        target = await this.resolveTarget(tx, actor, {
          taskId: body.taskId,
          projectId: body.projectId ?? (body.taskId ? undefined : row.projectId),
        });
      } else {
        await this.projects.loadWritable(tx, actor, row.projectId, 'timesheet.log');
      }
      let startedAt = row.startedAt;
      let endedAt = row.endedAt;
      let minutes = row.durationMinutes as number;
      let workDate = dateOnly(row.workDate);
      if (body.startedAt && body.endedAt) {
        if (body.endedAt <= body.startedAt) {
          throw unprocessable(TIME_ERROR.TARGET, 'endedAt must be after startedAt');
        }
        startedAt = body.startedAt;
        endedAt = body.endedAt;
        minutes = minutesBetween(startedAt, endedAt);
        workDate = localDate(startedAt, row.timeZone);
      } else if (body.durationMinutes !== undefined) {
        minutes = body.durationMinutes;
        if (startedAt) endedAt = new Date(startedAt.getTime() + minutes * 60_000);
      }
      if (body.workDate !== undefined) {
        if (startedAt) {
          throw unprocessable(
            TIME_ERROR.TARGET,
            'An entry with an interval takes its date from it',
          );
        }
        workDate = body.workDate;
      }
      // A flagged (over-a-day) entry keeps its duration unless the member re-enters the time; any new time is capped at a day.
      const timeChanged = body.startedAt !== undefined || body.durationMinutes !== undefined;
      const stillReview = row.needsReview && !timeChanged;
      if (minutes < 1 || (minutes > MAX_ENTRY_MINUTES && !stillReview)) {
        throw unprocessable(TIME_ERROR.TARGET, 'Duration must be between 1 minute and 24 hours');
      }
      if (startedAt && endedAt) {
        if (timeChanged) {
          this.assertNotFuture(endedAt, now);
          await this.assertNoOverlap(tx, actor, startedAt, endedAt, now, id);
        }
      } else {
        this.assertNotFuture(new Date(`${workDate}T00:00:00Z`), now);
      }
      await this.assertOpenPeriods(tx, actor, [dateOnly(row.workDate), workDate]);
      const before = snapshot(row);
      const res = await tx.timeEntry.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: {
          ...target,
          startedAt,
          endedAt,
          durationMinutes: minutes,
          workDate: new Date(`${workDate}T00:00:00Z`),
          ...(body.note !== undefined ? { note: body.note } : {}),
          needsReview: stillReview,
          revision: row.revision + 1,
        },
      });
      if (res.count !== 1) throw staleVersion('Time entry');
      const fresh = await tx.timeEntry.findFirstOrThrow({ where: { id } });
      await this.addRevision(tx, actor, fresh, 'correction', before, body.reason);
      await this.syncTaskMinutes(tx, actor, [row.taskId, fresh.taskId]);
      await recordChange(tx, actor, {
        operation: 'time.correct',
        resourceType: 'time_entry',
        resourceId: id,
        summary: { reason: body.reason, revision: fresh.revision },
      });
      return this.toDto(fresh);
    });
  }

  async voidEntry(actor: Actor, id: string, body: VoidEntryBody): Promise<TimeEntryDto> {
    return this.run(actor, async (tx) => {
      await this.lockMember(tx, actor);
      const row = await this.loadOwn(tx, actor, id);
      this.assertEditable(row);
      // Same gate as a correction: the project must still be visible, writable (not archived) and loggable by the caller.
      await this.projects.loadWritable(tx, actor, row.projectId, 'timesheet.log');
      await this.assertOpenPeriods(tx, actor, [dateOnly(row.workDate)]);
      const before = snapshot(row);
      const res = await tx.timeEntry.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: { status: 'voided', revision: row.revision + 1 },
      });
      if (res.count !== 1) throw staleVersion('Time entry');
      const fresh = await tx.timeEntry.findFirstOrThrow({ where: { id } });
      await this.addRevision(tx, actor, fresh, 'void', before, body.reason);
      await this.syncTaskMinutes(tx, actor, [fresh.taskId]);
      await recordChange(tx, actor, {
        operation: 'time.void',
        resourceType: 'time_entry',
        resourceId: id,
        summary: { reason: body.reason },
      });
      return this.toDto(fresh);
    });
  }
}
