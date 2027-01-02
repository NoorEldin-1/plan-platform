import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import {
  dayInZone,
  getReportType,
  nextRunAfter,
  reportTypeIds,
  reportTypeRequires,
  resolveParams,
  resolveScope,
  runReport,
  type ReportParams,
  type ReportResult,
} from '@plan/reports';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange, recordDenied } from '../organizations/audit.js';
import { notFound, unprocessable } from '../organizations/errors.js';
import { FILES_RUNTIME, type FilesRuntime } from '../files/index.js';
import {
  exportAccessRevoked,
  exportExpired,
  exportNotReady,
  fromReportError,
  recipientInvalid,
  storageUnavailable,
  tooManyExports,
} from './reports.errors.js';
import type {
  CreateExportBody,
  CreateScheduleBody,
  RunReportQuery,
  UpdateScheduleBody,
} from './reports.schemas.js';

/** The interactive page shows at most this many rows (the export has no cap). */
export const VIEW_ROW_CAP = 1000;
/** Exports a member may have waiting or running at the same time. */
export const MAX_OPEN_EXPORTS = 5;
export const EXPORT_EVENT = 'report.export_requested';

export interface ExportJobDto {
  id: string;
  type: string;
  format: string;
  params: unknown;
  status: string;
  rowCount: number | null;
  sizeBytes: number | null;
  fileName: string | null;
  errorCode: string | null;
  scheduleId: string | null;
  requestedAt: string;
  completedAt: string | null;
  expiresAt: string | null;
  /** Completed and not yet expired (the download re-checks access on top). */
  downloadable: boolean;
}

export interface ScheduleDto {
  id: string;
  name: string;
  type: string;
  params: unknown;
  cadence: string;
  hour: number;
  weekday: number | null;
  dayOfMonth: number | null;
  active: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  recipientMembershipIds: string[];
  version: number;
}

export interface ScheduleRunDto {
  id: string;
  recipientMembershipId: string;
  runAt: string;
  outcome: string;
  reason: string | null;
  exportJobId: string | null;
}

type JobRow = Prisma.ExportJobGetPayload<object>;
type ScheduleRow = Prisma.ReportScheduleGetPayload<object>;

const toParams = (p: CreateExportBody | RunReportQuery): ReportParams => ({
  from: p.from,
  to: p.to,
  granularity: p.granularity,
  workspaceId: p.workspaceId,
  departmentId: p.departmentId,
  projectId: p.projectId,
  currency: p.currency,
  brandId: p.brandId,
});

function jobDto(j: JobRow, now = new Date()): ExportJobDto {
  return {
    id: j.id,
    type: j.reportType,
    format: j.format,
    params: j.params,
    status: j.status,
    rowCount: j.rowCount,
    sizeBytes: j.sizeBytes === null ? null : Number(j.sizeBytes),
    fileName: j.fileName,
    errorCode: j.errorCode,
    scheduleId: j.scheduleId,
    requestedAt: j.requestedAt.toISOString(),
    completedAt: j.completedAt?.toISOString() ?? null,
    expiresAt: j.expiresAt?.toISOString() ?? null,
    downloadable: j.status === 'completed' && j.expiresAt !== null && j.expiresAt > now,
  };
}

function scheduleDto(s: ScheduleRow, recipients: string[]): ScheduleDto {
  return {
    id: s.id,
    name: s.name,
    type: s.reportType,
    params: s.params,
    cadence: s.cadence,
    hour: s.hour,
    weekday: s.weekday,
    dayOfMonth: s.dayOfMonth,
    active: s.active,
    nextRunAt: s.nextRunAt.toISOString(),
    lastRunAt: s.lastRunAt?.toISOString() ?? null,
    recipientMembershipIds: recipients,
    version: s.version,
  };
}

/**
 * Reports and exports (task 3.12). The figures come from `@plan/reports`, the one engine the page, the export job
 * and the scheduled run share. Export files are produced by the worker; here a request is authorized and recorded,
 * and every DOWNLOAD re-evaluates the caller's access now (not when the export was requested).
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(FILES_RUNTIME) private readonly runtime: FilesRuntime | null,
  ) {}

  private tenant<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  types(): { id: string }[] {
    return reportTypeIds().map((id) => ({ id }));
  }

  // ---- the page ----------------------------------------------------------------------------------

  async run(actor: Actor, q: RunReportQuery): Promise<ReportResult> {
    try {
      return await this.tenant(actor, (tx) =>
        runReport({
          tx,
          organizationId: actor.organizationId,
          principal: actor.principal,
          type: q.type,
          params: toParams(q),
          permission: 'report.read',
          maxRows: VIEW_ROW_CAP,
        }),
      );
    } catch (e) {
      throw fromReportError(e);
    }
  }

  // ---- exports -----------------------------------------------------------------------------------

  /** `options.inTransaction` runs inside the transaction that records the job (see TasksService.create). */
  async createExport(
    actor: Actor,
    body: CreateExportBody,
    options: { inTransaction?: (tx: Tx, exportJobId: string) => Promise<void> } = {},
  ): Promise<ExportJobDto> {
    try {
      getReportType(body.type);
      const job = await this.tenant(actor, async (tx) => {
        const org = await tx.organization.findUniqueOrThrow({
          where: { id: actor.organizationId },
          select: { timeZone: true },
        });
        const today = dayInZone(new Date(), org.timeZone);
        const { period, granularity } = resolveParams(toParams(body), today, org.timeZone);
        // Authorize now: a project filter the caller cannot see is a 404, and an export with nothing to export is
        // still allowed (it is an empty file), but the scope is evaluated again by the worker and at download.
        await resolveScope(tx, actor.organizationId, actor.principal, 'report.export', {
          ...(body.workspaceId ? { workspaceId: body.workspaceId } : {}),
          ...(body.departmentId ? { departmentId: body.departmentId } : {}),
          ...(body.projectId ? { projectId: body.projectId } : {}),
        });
        const open = await tx.exportJob.count({
          where: {
            organizationId: actor.organizationId,
            requestedByMembershipId: actor.membershipId,
            status: { in: ['queued', 'running'] },
          },
        });
        if (open >= MAX_OPEN_EXPORTS) throw tooManyExports(MAX_OPEN_EXPORTS);
        const params = {
          from: period.from,
          to: period.to,
          granularity,
          ...(body.workspaceId ? { workspaceId: body.workspaceId } : {}),
          ...(body.departmentId ? { departmentId: body.departmentId } : {}),
          ...(body.projectId ? { projectId: body.projectId } : {}),
          ...(body.currency ? { currency: body.currency } : {}),
          ...(body.brandId ? { brandId: body.brandId } : {}),
        };
        const row = await tx.exportJob.create({
          data: {
            organizationId: actor.organizationId,
            requestedByMembershipId: actor.membershipId,
            reportType: body.type,
            format: body.format,
            params,
          },
        });
        await recordChange(tx, actor, {
          operation: 'report.export.request',
          resourceType: 'export_job',
          resourceId: row.id,
          summary: { type: body.type, format: body.format, params },
          eventType: EXPORT_EVENT,
          payload: { exportJobId: row.id },
        });
        if (options.inTransaction) await options.inTransaction(tx, row.id);
        return row;
      });
      return jobDto(job);
    } catch (e) {
      throw fromReportError(e);
    }
  }

  listExports(actor: Actor): Promise<{ items: ExportJobDto[] }> {
    return this.tenant(actor, async (tx) => {
      const rows = await tx.exportJob.findMany({
        where: {
          organizationId: actor.organizationId,
          requestedByMembershipId: actor.membershipId,
        },
        orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
        take: 50,
      });
      const now = new Date();
      return { items: rows.map((r) => jobDto(r, now)) };
    });
  }

  private async ownJob(tx: Tx, actor: Actor, id: string): Promise<JobRow> {
    // Another member's export, another organization's and an unknown id are all the same 404.
    const row = await tx.exportJob.findFirst({
      where: {
        id,
        organizationId: actor.organizationId,
        requestedByMembershipId: actor.membershipId,
      },
    });
    if (!row) throw notFound('Export');
    return row;
  }

  getExport(actor: Actor, id: string): Promise<ExportJobDto> {
    return this.tenant(actor, async (tx) => jobDto(await this.ownJob(tx, actor, id)));
  }

  /**
   * Authorization is re-evaluated NOW: the caller must still be allowed to export every project whose figures are in
   * the file (a revoked grant, a removed membership or a project that became private all deny), on top of the route's
   * `report.export` guard. Only then is a short-lived signed URL issued, after the audit row committed.
   */
  async download(
    actor: Actor,
    id: string,
  ): Promise<{ url: string; expiresAt: string; fileName: string; sizeBytes: number }> {
    if (!this.runtime) throw storageUnavailable();
    const store = this.runtime.store;
    let job: JobRow;
    let denied = false;
    try {
      job = await this.tenant(actor, async (tx) => {
        const row = await this.ownJob(tx, actor, id);
        if (row.status !== 'completed') throw exportNotReady(row.status);
        // the worker removes the file, and with it the key, after the expiry: expired comes first
        if (!row.expiresAt || row.expiresAt <= new Date()) throw exportExpired();
        if (!row.storageKey || !row.fileName) throw exportNotReady(row.status);
        const current = new Set(
          (await resolveScope(tx, actor.organizationId, actor.principal, 'report.export', {})).map(
            (p) => p.id,
          ),
        );
        const requires = reportTypeRequires(row.reportType);
        if (
          row.scopeProjectIds.some((p) => !current.has(p)) ||
          (requires && !can(actor.principal, requires, orgResource(actor.organizationId)))
        ) {
          denied = true;
          throw exportAccessRevoked();
        }
        await recordChange(tx, actor, {
          operation: 'report.export.download',
          resourceType: 'export_job',
          resourceId: row.id,
          summary: { type: row.reportType, format: row.format },
        });
        return row;
      });
    } catch (e) {
      if (denied) {
        await recordDenied(this.db, actor, {
          operation: 'report.export.download',
          resourceType: 'export_job',
          resourceId: id,
          summary: { reason: 'access_revoked' },
        });
      }
      throw e;
    }
    const { url, expiresAt } = store.presignGet(job.storageKey!, {
      fileName: job.fileName!,
      contentType: 'text/csv; charset=utf-8',
    });
    return {
      url,
      expiresAt: expiresAt.toISOString(),
      fileName: job.fileName!,
      sizeBytes: Number(job.sizeBytes ?? 0),
    };
  }

  // ---- schedules ---------------------------------------------------------------------------------

  private async assertRecipients(tx: Tx, actor: Actor, ids: readonly string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    const found = await tx.membership.findMany({
      where: { organizationId: actor.organizationId, id: { in: unique }, status: 'active' },
      select: { id: true },
    });
    const ok = new Set(found.map((m) => m.id));
    const bad = unique.filter((i) => !ok.has(i));
    if (bad.length > 0) throw recipientInvalid(bad);
    return unique;
  }

  private async recipientsOf(tx: Tx, actor: Actor, scheduleId: string): Promise<string[]> {
    const rows = await tx.reportScheduleRecipient.findMany({
      where: { organizationId: actor.organizationId, scheduleId },
      select: { membershipId: true },
      orderBy: { membershipId: 'asc' },
    });
    return rows.map((r) => r.membershipId);
  }

  async createSchedule(actor: Actor, body: CreateScheduleBody): Promise<ScheduleDto> {
    try {
      getReportType(body.type);
    } catch (e) {
      throw fromReportError(e);
    }
    return this.tenant(actor, async (tx) => {
      const org = await tx.organization.findUniqueOrThrow({
        where: { id: actor.organizationId },
        select: { timeZone: true },
      });
      // The owner must be able to see a project filter; recipients are evaluated at every run.
      try {
        await resolveScope(tx, actor.organizationId, actor.principal, 'report.export', {
          ...(body.workspaceId ? { workspaceId: body.workspaceId } : {}),
          ...(body.departmentId ? { departmentId: body.departmentId } : {}),
          ...(body.projectId ? { projectId: body.projectId } : {}),
        });
      } catch (e) {
        throw fromReportError(e);
      }
      const recipients = await this.assertRecipients(tx, actor, body.recipientMembershipIds);
      const params = {
        window: body.window,
        ...(body.granularity ? { granularity: body.granularity } : {}),
        ...(body.workspaceId ? { workspaceId: body.workspaceId } : {}),
        ...(body.departmentId ? { departmentId: body.departmentId } : {}),
        ...(body.projectId ? { projectId: body.projectId } : {}),
        ...(body.currency ? { currency: body.currency } : {}),
        ...(body.brandId ? { brandId: body.brandId } : {}),
      };
      const row = await tx.reportSchedule.create({
        data: {
          organizationId: actor.organizationId,
          ownerMembershipId: actor.membershipId,
          name: body.name,
          reportType: body.type,
          params,
          cadence: body.cadence,
          hour: body.hour,
          weekday: body.weekday ?? null,
          dayOfMonth: body.dayOfMonth ?? null,
          nextRunAt: nextRunAfter(
            new Date(),
            {
              cadence: body.cadence,
              hour: body.hour,
              weekday: body.weekday ?? null,
              dayOfMonth: body.dayOfMonth ?? null,
            },
            org.timeZone,
          ),
        },
      });
      await tx.reportScheduleRecipient.createMany({
        data: recipients.map((membershipId) => ({
          organizationId: actor.organizationId,
          scheduleId: row.id,
          membershipId,
        })),
      });
      await recordChange(tx, actor, {
        operation: 'report.schedule.create',
        resourceType: 'report_schedule',
        resourceId: row.id,
        summary: {
          name: body.name,
          type: body.type,
          cadence: body.cadence,
          recipients: recipients.length,
        },
      });
      return scheduleDto(row, [...recipients].sort());
    });
  }

  listSchedules(actor: Actor): Promise<{ items: ScheduleDto[] }> {
    return this.tenant(actor, async (tx) => {
      const rows = await tx.reportSchedule.findMany({
        where: { organizationId: actor.organizationId, ownerMembershipId: actor.membershipId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 100,
      });
      const items: ScheduleDto[] = [];
      for (const r of rows) items.push(scheduleDto(r, await this.recipientsOf(tx, actor, r.id)));
      return { items };
    });
  }

  private async ownSchedule(tx: Tx, actor: Actor, id: string): Promise<ScheduleRow> {
    const row = await tx.reportSchedule.findFirst({
      where: { id, organizationId: actor.organizationId, ownerMembershipId: actor.membershipId },
    });
    if (!row) throw notFound('Schedule');
    return row;
  }

  updateSchedule(actor: Actor, id: string, body: UpdateScheduleBody): Promise<ScheduleDto> {
    return this.tenant(actor, async (tx) => {
      const cur = await this.ownSchedule(tx, actor, id);
      const org = await tx.organization.findUniqueOrThrow({
        where: { id: actor.organizationId },
        select: { timeZone: true },
      });
      const cadence = (body.cadence ?? cur.cadence) as 'daily' | 'weekly' | 'monthly';
      const hour = body.hour ?? cur.hour;
      // Changing the cadence replaces its day; keeping it keeps the stored day unless a new one is given.
      const weekday =
        cadence === 'weekly' ? (body.weekday ?? (body.cadence ? null : cur.weekday)) : null;
      const dayOfMonth =
        cadence === 'monthly' ? (body.dayOfMonth ?? (body.cadence ? null : cur.dayOfMonth)) : null;
      if (
        (cadence === 'weekly' && weekday === null) ||
        (cadence === 'monthly' && dayOfMonth === null)
      ) {
        throw unprocessable('VALIDATION_FAILED', 'The cadence needs its day', {
          fields: { [cadence === 'weekly' ? 'weekday' : 'dayOfMonth']: ['required'] },
        });
      }
      const timingChanged =
        body.cadence !== undefined ||
        body.hour !== undefined ||
        body.weekday !== undefined ||
        body.dayOfMonth !== undefined;
      const reactivated = body.active === true && !cur.active;
      const row = await tx.reportSchedule.update({
        where: { id: cur.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.active !== undefined ? { active: body.active } : {}),
          cadence,
          hour,
          weekday,
          dayOfMonth,
          ...(timingChanged || reactivated
            ? {
                nextRunAt: nextRunAfter(
                  new Date(),
                  { cadence, hour, weekday, dayOfMonth },
                  org.timeZone,
                ),
              }
            : {}),
        },
      });
      let recipients: string[];
      if (body.recipientMembershipIds) {
        recipients = await this.assertRecipients(tx, actor, body.recipientMembershipIds);
        await tx.reportScheduleRecipient.deleteMany({
          where: { organizationId: actor.organizationId, scheduleId: cur.id },
        });
        await tx.reportScheduleRecipient.createMany({
          data: recipients.map((membershipId) => ({
            organizationId: actor.organizationId,
            scheduleId: cur.id,
            membershipId,
          })),
        });
      } else {
        recipients = await this.recipientsOf(tx, actor, cur.id);
      }
      await recordChange(tx, actor, {
        operation: 'report.schedule.update',
        resourceType: 'report_schedule',
        resourceId: cur.id,
        summary: { changed: Object.keys(body) },
      });
      return scheduleDto(row, [...recipients].sort());
    });
  }

  scheduleRuns(actor: Actor, id: string): Promise<{ items: ScheduleRunDto[] }> {
    return this.tenant(actor, async (tx) => {
      await this.ownSchedule(tx, actor, id);
      const rows = await tx.reportScheduleRun.findMany({
        where: { organizationId: actor.organizationId, scheduleId: id },
        orderBy: [{ runAt: 'desc' }, { id: 'desc' }],
        take: 100,
      });
      return {
        items: rows.map((r) => ({
          id: r.id,
          recipientMembershipId: r.recipientMembershipId,
          runAt: r.runAt.toISOString(),
          outcome: r.outcome,
          reason: r.reason,
          exportJobId: r.exportJobId,
        })),
      };
    });
  }
}
