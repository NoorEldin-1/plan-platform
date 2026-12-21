import { Module } from '@nestjs/common';
import { AUTH_CONFIG, type AuthConfig } from '../../auth/auth.config.js';
import { AuthModule } from '../../auth/auth.module.js';
import { McpController } from './mcp.controller.js';
import { McpMetadataController } from './mcp-metadata.controller.js';
import { loadMcpConfig, MCP_CONFIG } from './mcp.config.js';

/** MCP server: PLAN as tools for external MCP clients (claude.ai, Claude Code, ...). Flag `mcp.server`. */
@Module({
  imports: [AuthModule],
  controllers: [McpController, McpMetadataController],
  providers: [
    {
      provide: MCP_CONFIG,
      inject: [AUTH_CONFIG],
      useFactory: (auth: AuthConfig) => loadMcpConfig(auth.issuer),
    },
  ],
})
export class McpServerModule {}
