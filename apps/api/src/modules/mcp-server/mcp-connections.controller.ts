import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { z } from 'zod';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/require-feature.js';
import {
  McpConnectionsService,
  type McpConnectionDto,
  type McpMemberAccessDto,
} from './mcp-connections.service.js';

/** One token or connection; without `id` all of the member's. */
const revokeMemberAccessBody = z.strictObject({ id: z.uuid().optional() });
type RevokeMemberAccessInput = z.infer<typeof revokeMemberAccessBody>;

/** The caller's own AI apps connected over OAuth, in the acting organization. */
@Controller('mcp-connections')
@RequireFeature('mcp.server')
@SkipPermissionCheck()
export class McpConnectionsController {
  constructor(private readonly connections: McpConnectionsService) {}

  @Get()
  list(@CurrentActor() actor: Actor): Promise<{ items: McpConnectionDto[] }> {
    return this.connections.list(actor);
  }

  @Post(':id/revoke')
  @HttpCode(200)
  revoke(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<{ id: string }> {
    return this.connections.revoke(actor, id);
  }
}

/** A member's AI apps (OAuth connections and personal tokens), for whoever may suspend that member. */
@Controller('members/:id/mcp-connections')
@RequireFeature('mcp.server')
export class McpMemberAccessController {
  constructor(private readonly connections: McpConnectionsService) {}

  @Get()
  @RequireAnyScope('member.suspend')
  list(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<{ items: McpMemberAccessDto[] }> {
    return this.connections.listOfMember(actor, id);
  }

  @Post('revoke')
  @HttpCode(200)
  @RequireAnyScope('member.suspend')
  revoke(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(revokeMemberAccessBody)) body: RevokeMemberAccessInput,
  ): Promise<{ revoked: number }> {
    return this.connections.revokeOfMember(actor, id, body.id);
  }
}
