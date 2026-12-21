import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { SkipPermissionCheck } from '@plan/permissions/nest';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/require-feature.js';
import { createMcpTokenBody, type CreateMcpTokenInput } from './mcp-tokens.schemas.js';
import { McpTokensService, type McpTokenDto } from './mcp-tokens.service.js';

/**
 * The caller's own MCP personal access tokens in the acting organization. Any staff member may hold tokens: a token
 * never grants more than the member's own permissions (every tool call re-checks them).
 */
@Controller('mcp-tokens')
@RequireFeature('mcp.server')
@SkipPermissionCheck()
export class McpTokensController {
  constructor(private readonly tokens: McpTokensService) {}

  @Get()
  list(@CurrentActor() actor: Actor): Promise<{ items: McpTokenDto[] }> {
    return this.tokens.list(actor);
  }

  /** The raw token is in this response only. */
  @Post()
  create(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(createMcpTokenBody)) body: CreateMcpTokenInput,
  ): Promise<{ token: string; item: McpTokenDto }> {
    return this.tokens.create(actor, body);
  }

  @Post(':id/revoke')
  @HttpCode(200)
  revoke(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<McpTokenDto> {
    return this.tokens.revoke(actor, id);
  }
}
