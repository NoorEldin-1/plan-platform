import { Module } from '@nestjs/common';
import { AgentToolsModule } from '../agent-tools/index.js';
import { AiGatewayModule } from '../ai-gateway/index.js';
import { ProjectsModule } from '../projects/index.js';
import { TasksModule } from '../tasks/index.js';
import { AgentController } from './agent.controller.js';
import { AgentLoop } from './agent-loop.js';
import { AgentService } from './agent.service.js';
import { ConversationsService } from './conversations.service.js';
import { PendingActionsService } from './pending-actions.service.js';

/**
 * Plan Assistant (agent): a confirm-before-write chat over the shared tool registry, on the AI gateway. Flag
 * `ai.agent` (default off) plus `ai`; permission `ai.use`.
 */
@Module({
  imports: [AgentToolsModule, AiGatewayModule, ProjectsModule, TasksModule],
  controllers: [AgentController],
  providers: [ConversationsService, PendingActionsService, AgentLoop, AgentService],
})
export class AiAgentModule {}
