import { Controller, Get, Query, Res, StreamableFile } from '@nestjs/common';
import { RequirePermission } from '@plan/permissions/nest';
import { RequireMfa } from '../../common/security/mfa.js';
import { RateLimit } from '../../common/security/rate-limit.js';
import { Readable } from 'node:stream';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { ZodPipe } from '../organizations/zod.pipe.js';
import { AUDIT_CSV_COLUMNS, csvLine } from './audit.csv.js';
import {
  auditExportQuery,
  auditLogQuery,
  type AuditExportQuery,
  type AuditLogQuery,
  type AuditPage,
} from './audit.schemas.js';
import { AuditService } from './audit.service.js';

/** The slice of the HTTP response the export needs (the platform adapter is not imported). */
interface HeaderSetter {
  setHeader(name: string, value: string): void;
}

/** Spec p.15 `GET /audit-logs`. Organization-scoped `audit.read` (Owner by default). */
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  @RequirePermission('audit.read')
  list(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(auditLogQuery)) query: AuditLogQuery,
  ): Promise<AuditPage> {
    return this.audit.list(actor, query);
  }

  /**
   * CSV export. Needs `audit.export` (its own permission, separate from reading), is itself written to the
   * audit log, is tenant-scoped, capped, and streamed in batches. Declared before any `:id` route.
   */
  @Get('export')
  @RateLimit('export')
  // Bulk read of the audit trail: privileged even though it is a GET.
  @RequireMfa('audit.export')
  @RequirePermission('audit.export')
  async export(
    @CurrentActor() actor: Actor,
    @Query(new ZodPipe(auditExportQuery)) query: AuditExportQuery,
    @Res({ passthrough: true }) res: HeaderSetter,
  ): Promise<StreamableFile> {
    const job = await this.audit.startExport(actor, query);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Export-Truncated', job.truncated ? 'true' : 'false');
    const name = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
    async function* chunks(): AsyncGenerator<string> {
      yield csvLine(AUDIT_CSV_COLUMNS);
      for await (const batch of job.rows()) {
        yield batch
          .map((r) =>
            csvLine([
              r.id,
              r.createdAt,
              r.operation,
              r.outcome,
              r.actorUserId,
              r.resourceType,
              r.resourceId,
              r.resourceRevision,
              r.correlationId,
              r.summary,
            ]),
          )
          .join('');
      }
    }
    return new StreamableFile(Readable.from(chunks()), {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="${name}"`,
    });
  }
}
