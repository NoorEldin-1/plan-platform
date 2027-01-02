import { Module, type OnModuleInit } from '@nestjs/common';
import { AUTH_CONFIG, type AuthConfig } from '../../auth/auth.config.js';
import { AuthModule } from '../../auth/auth.module.js';
import { RATE_LIMIT_STORE } from '../../common/security/rate-limit.config.js';
import type { RateLimitStore } from '../../common/security/rate-limit.store.js';
import { ReadinessModule } from '../../readiness/readiness.module.js';
import { MemberLifecycleHooks } from '../members/member-lifecycle.hooks.js';
import { OrgAccessModule } from '../org-access.module.js';
import { ProjectsModule } from '../projects/index.js';
import { AgentToolsModule } from '../agent-tools/index.js';
import { McpActivityController } from './mcp-activity.controller.js';
import { McpApprovalsController } from './mcp-approvals.controller.js';
import { McpApprovalsService } from './mcp-approvals.service.js';
import { McpClientNames } from './mcp-client-names.js';
import {
  McpConnectionsController,
  McpMemberAccessController,
} from './mcp-connections.controller.js';
import { McpConnectionsService } from './mcp-connections.service.js';
import { confirmationKey, McpConfirmations } from './mcp-confirmation.js';
import { McpController } from './mcp.controller.js';
import { McpMetadataController } from './mcp-metadata.controller.js';
import { loadMcpConfig, MCP_CONFIG } from './mcp.config.js';
import { MCP_CONFIRMATIONS } from './mcp-server.tokens.js';
import { McpTokensController } from './mcp-tokens.controller.js';
import { McpTokensService } from './mcp-tokens.service.js';

/** MCP server: Plane as tools for external MCP clients (claude.ai, Claude Code, ...). Flag `mcp.server`. */
@Module({
  imports: [AuthModule, AgentToolsModule, OrgAccessModule, ProjectsModule, ReadinessModule],
  controllers: [
    McpController,
    McpMetadataController,
    McpTokensController,
    McpActivityController,
    McpApprovalsController,
    McpConnectionsController,
    McpMemberAccessController,
  ],
  providers: [
    {
      provide: MCP_CONFIG,
      inject: [AUTH_CONFIG],
      useFactory: (auth: AuthConfig) => loadMcpConfig(auth.issuer),
    },
    {
      provide: MCP_CONFIRMATIONS,
      inject: [RATE_LIMIT_STORE],
      useFactory: (store: RateLimitStore) => new McpConfirmations(confirmationKey(), store),
    },
    McpTokensService,
    McpApprovalsService,
    McpConnectionsService,
    McpClientNames,
  ],
  exports: [McpTokensService],
})
export class McpServerModule implements OnModuleInit {
  constructor(
    private readonly memberHooks: MemberLifecycleHooks,
    private readonly connections: McpConnectionsService,
  ) {}

  onModuleInit(): void {
    this.memberHooks.onSuspended((tx, actor, id) =>
      this.connections.onMemberSuspended(tx, actor, id),
    );
  }
}
