import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { UuidPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/require-feature.js';
import { McpApprovalsService, type McpApprovalDto } from './mcp-approvals.service.js';

/**
 * Protected actions AI apps asked for in the caller's name, decided by the caller in the app. No tool reaches these
 * routes (`excluded-routes.ts`, `human-approval`): the one who asks must never be the one who decides.
 */
@Controller('mcp-approvals')
@RequireFeature('mcp.server')
@SkipPermissionCheck()
export class McpApprovalsController {
  constructor(private readonly approvals: McpApprovalsService) {}

  @Get()
  list(@CurrentActor() actor: Actor): Promise<{ items: McpApprovalDto[] }> {
    return this.approvals.list(actor);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<{ id: string; status: 'approved' | 'rejected' }> {
    return this.approvals.decide(actor, id, 'approved');
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<{ id: string; status: 'approved' | 'rejected' }> {
    return this.approvals.decide(actor, id, 'rejected');
  }
}
