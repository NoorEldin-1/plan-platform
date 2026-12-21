import { Controller, Get, Inject } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { DB } from '../../database/database.module.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireFeature } from '../tenant-settings/require-feature.js';

/** Rows shown on the connections page. */
export const MCP_ACTIVITY_MAX = 20;

export interface McpActivityDto {
  id: string;
  at: string;
  operation: string;
  resourceType: string;
  outcome: string;
  clientName: string | null;
}

/**
 * The caller's own recent MCP activity (`/me/connections`): the last audit rows of the active organization whose
 * actor is the caller and whose channel is `mcp`. Self-scoped, so it needs no `audit.read`: it never shows another
 * member's rows (RLS keeps the organization, the query keeps the actor).
 */
@Controller('me/mcp-activity')
@RequireFeature('mcp.server')
@SkipPermissionCheck()
export class McpActivityController {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  @Get()
  async list(@CurrentActor() actor: Actor): Promise<{ items: McpActivityDto[] }> {
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.auditLog.findMany({
          where: {
            organizationId: actor.organizationId,
            actorUserId: actor.userId,
            channel: 'mcp',
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: MCP_ACTIVITY_MAX,
          select: {
            id: true,
            createdAt: true,
            operation: true,
            resourceType: true,
            outcome: true,
            clientName: true,
          },
        }),
      { db: this.db },
    );
    return {
      items: rows.map((r) => ({
        id: r.id,
        at: r.createdAt.toISOString(),
        operation: r.operation,
        resourceType: r.resourceType,
        outcome: r.outcome,
        clientName: r.clientName,
      })),
    };
  }
}
