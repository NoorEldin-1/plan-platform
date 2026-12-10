import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { decodeCursor, encodeCursor } from './audit.cursor.js';
import {
  redactSummary,
  type AuditLogDto,
  type AuditLogQuery,
  type AuditPage,
} from './audit.schemas.js';

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  /**
   * Newest first, keyset-paginated on (created_at, id) so a page boundary is stable while new rows are
   * being appended. Runs in the caller's tenant context: Postgres RLS (`audit_logs.tenant_read`) is the
   * isolation boundary, the explicit organizationId filter is a second, independent one.
   */
  async list(actor: Actor, query: AuditLogQuery): Promise<AuditPage> {
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.auditLog.findMany({
          where: {
            organizationId: actor.organizationId,
            ...(query.operation ? { operation: query.operation } : {}),
            ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
            ...(query.resourceType ? { resourceType: query.resourceType } : {}),
            ...(query.resourceId ? { resourceId: query.resourceId } : {}),
            ...(query.from || query.to
              ? {
                  createdAt: {
                    ...(query.from ? { gte: query.from } : {}),
                    ...(query.to ? { lte: query.to } : {}),
                  },
                }
              : {}),
            ...(after
              ? {
                  OR: [
                    { createdAt: { lt: after.createdAt } },
                    { createdAt: after.createdAt, id: { lt: after.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
        }),
      { db: this.db },
    );

    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r): AuditLogDto => ({
        id: r.id,
        operation: r.operation,
        resourceType: r.resourceType,
        resourceId: r.resourceId,
        resourceRevision: r.resourceRevision,
        actorUserId: r.actorUserId,
        summary: redactSummary(r.summary),
        organizationId: r.organizationId,
        correlationId: r.correlationId,
        createdAt: r.createdAt.toISOString(),
        outcome: r.outcome,
      })),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
    };
  }
}
