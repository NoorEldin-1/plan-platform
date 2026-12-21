import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/index.js';
import { ProjectsModule } from '../projects/index.js';
import { TasksModule } from '../tasks/index.js';
import { AgentController } from './agent.controller.js';
import { AgentLoop } from './agent-loop.js';
import { AgentService } from './agent.service.js';
import { ConversationsService } from './conversations.service.js';
import { PendingActionsService } from './pending-actions.service.js';
import { AGENT_TOOL_RUNNER } from './tool-runner.port.js';
import { StubToolRunner } from './tool-runner.stub.js';

/**
 * Plan Assistant (agent): a confirm-before-write chat over the shared tool registry, on the AI gateway. Flag
 * `ai.agent` (default off) plus `ai`; permission `ai.use`.
 */
@Module({
  imports: [AiGatewayModule, ProjectsModule, TasksModule],
  controllers: [AgentController],
  providers: [
    ConversationsService,
    PendingActionsService,
    AgentLoop,
    AgentService,
    StubToolRunner,
    { provide: AGENT_TOOL_RUNNER, useExisting: StubToolRunner },
  ],
})
export class AiAgentModule {}
