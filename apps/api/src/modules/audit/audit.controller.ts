import { Controller, Get, Query } from '@nestjs/common';
import { RequirePermission } from '@plan/permissions/nest';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { ZodPipe } from '../organizations/zod.pipe.js';
import { auditLogQuery, type AuditLogQuery, type AuditPage } from './audit.schemas.js';
import { AuditService } from './audit.service.js';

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
}
