import { Module } from '@nestjs/common';
import { AUTH_CONFIG, type AuthConfig } from '../../auth/auth.config.js';
import { AuthModule } from '../../auth/auth.module.js';
import { RATE_LIMIT_STORE } from '../../common/security/rate-limit.config.js';
import type { RateLimitStore } from '../../common/security/rate-limit.store.js';
import { ReadinessModule } from '../../readiness/readiness.module.js';
import { ProjectsModule } from '../projects/index.js';
import { AgentToolsModule } from '../agent-tools/index.js';
import { McpActivityController } from './mcp-activity.controller.js';
import { McpApprovalsController } from './mcp-approvals.controller.js';
import { McpApprovalsService } from './mcp-approvals.service.js';
import { McpClientNames } from './mcp-client-names.js';
import { confirmationKey, McpConfirmations } from './mcp-confirmation.js';
import { McpController } from './mcp.controller.js';
import { McpMetadataController } from './mcp-metadata.controller.js';
import { loadMcpConfig, MCP_CONFIG } from './mcp.config.js';
import { MCP_CONFIRMATIONS } from './mcp-server.tokens.js';
import { McpTokensController } from './mcp-tokens.controller.js';
import { McpTokensService } from './mcp-tokens.service.js';

/** MCP server: Plane as tools for external MCP clients (claude.ai, Claude Code, ...). Flag `mcp.server`. */
@Module({
  imports: [AuthModule, AgentToolsModule, ProjectsModule, ReadinessModule],
  controllers: [
    McpController,
    McpMetadataController,
    McpTokensController,
    McpActivityController,
    McpApprovalsController,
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
    McpClientNames,
  ],
  exports: [McpTokensService],
})
export class McpServerModule {}
