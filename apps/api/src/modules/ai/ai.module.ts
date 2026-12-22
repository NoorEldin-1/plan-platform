import { Module } from '@nestjs/common';
import { AiGatewayModule } from '../ai-gateway/index.js';
import { ContentModule } from '../content/index.js';
import { KnowledgeModule } from '../knowledge/index.js';
import { ProceduresModule } from '../procedures/index.js';
import { ProjectsModule } from '../projects/index.js';
import { ReportsModule } from '../reports/index.js';
import { RisksModule } from '../risks/index.js';
import { TasksModule } from '../tasks/index.js';
import { AiAssistantService } from './ai.assistant.service.js';
import { AiController } from './ai.controller.js';
import { AiIndexRunner } from './ai.index-runner.js';
import { AiProposalsService } from './ai.proposals.service.js';
import { AiRetrievalService } from './ai.retrieval.service.js';
import { ProjectAnalysisController } from './project-analysis.controller.js';
import { ProjectAnalysisService } from './project-analysis.service.js';

/**
 * AI features (task 4.4): use-case endpoints with typed tools and an allowlist, proposals bound by hash and applied
 * by a separate human call through the domain services, and permission-scoped knowledge retrieval (pgvector).
 * Builds on the AI gateway (4.3) and the `ai` feature flag (4.6a).
 */
@Module({
  imports: [
    AiGatewayModule,
    ProjectsModule,
    TasksModule,
    RisksModule,
    ContentModule,
    KnowledgeModule,
    ReportsModule,
    ProceduresModule,
  ],
  controllers: [AiController, ProjectAnalysisController],
  providers: [
    AiAssistantService,
    AiProposalsService,
    AiRetrievalService,
    AiIndexRunner,
    ProjectAnalysisService,
  ],
  exports: [AiRetrievalService],
})
export class AiModule {}
