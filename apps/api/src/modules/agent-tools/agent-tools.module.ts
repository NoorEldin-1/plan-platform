import { Module } from '@nestjs/common';
import { ToolRunner } from './tool-runner.js';

/**
 * The shared tool layer of the MCP server and the Plan Assistant: one registry of user actions over the existing
 * domain services. Requires the domain modules in the application (tools resolve their services at call time) and
 * the global `TenantSettingsModule` (feature flags) and `DatabaseModule`.
 */
@Module({
  providers: [ToolRunner],
  exports: [ToolRunner],
})
export class AgentToolsModule {}
