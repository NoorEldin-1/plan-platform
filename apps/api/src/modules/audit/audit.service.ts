import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient } from '@plan/database';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { decodeCursor, encodeCursor } from './audit.cursor.js';
import {
  AUDIT_EXPORT_BATCH,
  AUDIT_EXPORT_MAX_ROWS,
  redactSummary,
  type AuditExportQuery,
  type AuditLogDto,
  type AuditLogQuery,
  type AuditOutcome,
  type AuditPage,
} from './audit.schemas.js';

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  private filterWhere(actor: Actor, query: AuditFilters): Prisma.AuditLogWhereInput {
    return {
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
    };
  }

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
            ...this.filterWhere(actor, query),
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
    const names = await this.actorNames(
      actor,
      page.flatMap((r) => (r.actorUserId ? [r.actorUserId] : [])),
    );
    return {
      items: page.map((r) => ({
        ...toDto(r),
        actorName: r.actorUserId ? (names.get(r.actorUserId) ?? null) : null,
      })),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
    };
  }

  /**
   * Display names for the actors on one page. Only people with a membership in THIS organisation are named
   * (the lookup runs in the caller's tenant context, so RLS on memberships is the boundary): the audit viewer
   * never learns the name of someone outside the organisation, and an actor who has since been removed shows as
   * an id. Nothing but the display name is read (no e-mail, no subject).
   */
  private async actorNames(actor: Actor, userIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Map();
    const people = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.membership.findMany({
          where: { organizationId: actor.organizationId, userId: { in: ids } },
          select: { userId: true, user: { select: { displayName: true } } },
        }),
      { db: this.db },
    );
    return new Map(people.map((p) => [p.userId, p.user.displayName]));
  }

  /**
   * Starts an export: records the export itself in the audit log (who, which filters, the row cap) in its own
   * committed transaction BEFORE any data leaves, and tells whether the cap will cut the result short.
   * The returned `rows()` generator then streams the rows in keyset batches, each batch in its own short
   * tenant transaction, so memory stays flat and no transaction is held open while the client reads.
   */
  async startExport(actor: Actor, query: AuditExportQuery): Promise<AuditExport> {
    const where = this.filterWhere(actor, query);
    const order = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
    const truncated = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const beyond = await tx.auditLog.findMany({
          where,
          orderBy: order,
          skip: AUDIT_EXPORT_MAX_ROWS,
          take: 1,
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            organizationId: actor.organizationId,
            actorUserId: actor.userId,
            operation: 'audit.export',
            resourceType: 'audit_log',
            resourceId: null,
            outcome: 'success',
            summary: {
              format: 'csv',
              maxRows: AUDIT_EXPORT_MAX_ROWS,
              truncated: beyond.length > 0,
              filters: {
                operation: query.operation ?? null,
                actorUserId: query.actorUserId ?? null,
                resourceType: query.resourceType ?? null,
                resourceId: query.resourceId ?? null,
                from: query.from?.toISOString() ?? null,
                to: query.to?.toISOString() ?? null,
              },
            },
            correlationId: actor.correlationId ?? null,
          },
        });
        return beyond.length > 0;
      },
      { db: this.db },
    );

    const db = this.db;
    async function* rows(): AsyncGenerator<AuditLogDto[]> {
      let after: { createdAt: Date; id: string } | undefined;
      let sent = 0;
      while (sent < AUDIT_EXPORT_MAX_ROWS) {
        const take = Math.min(AUDIT_EXPORT_BATCH, AUDIT_EXPORT_MAX_ROWS - sent);
        const batch = await withTenant(
          actor.organizationId,
          actor.userId,
          (tx) =>
            tx.auditLog.findMany({
              where: {
                ...where,
                ...(after
                  ? {
                      OR: [
                        { createdAt: { lt: after.createdAt } },
                        { createdAt: after.createdAt, id: { lt: after.id } },
                      ],
                    }
                  : {}),
              },
              orderBy: order,
              take,
            }),
          { db },
        );
        if (batch.length === 0) return;
        const last = batch[batch.length - 1];
        if (last) after = { createdAt: last.createdAt, id: last.id };
        sent += batch.length;
        yield batch.map(toDto);
        if (batch.length < take) return;
      }
    }
    return { truncated, rows };
  }
}

export interface AuditExport {
  truncated: boolean;
  rows: () => AsyncGenerator<AuditLogDto[]>;
}

type AuditFilters = AuditExportQuery;

function toDto(r: {
  id: string;
  operation: string;
  resourceType: string;
  resourceId: string | null;
  resourceRevision: number | null;
  actorUserId: string | null;
  summary: unknown;
  organizationId: string;
  correlationId: string | null;
  createdAt: Date;
  outcome: AuditOutcome;
  channel: string;
  clientName: string | null;
}): AuditLogDto {
  return {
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
    channel: r.channel === 'mcp' || r.channel === 'assistant' ? r.channel : 'ui',
    clientName: r.clientName,
  };
}
