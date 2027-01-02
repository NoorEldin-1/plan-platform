import { Body, Controller, Get, Header, HttpCode, Param, Post } from '@nestjs/common';
import { RateLimit } from '../../common/security/rate-limit.js';
import { CurrentActor, type Actor } from '../organizations/actor.js';
import { RequireAnyScope } from '../organizations/authz.js';
import { UuidPipe, ZodPipe } from '../organizations/zod.pipe.js';
import { RequireFeature } from '../tenant-settings/index.js';
import { AiAssistantService, type AssistResponseDto } from './ai.assistant.service.js';
import { AiProposalsService, type ProposalDto } from './ai.proposals.service.js';
import {
  applyProposalBody,
  contentDraftBody,
  decompositionBody,
  knowledgeBody,
  planningBody,
  reportQueryBody,
  risksBody,
  summaryBody,
  workloadBody,
  type ApplyProposalBody,
  type ContentDraftBody,
  type DecompositionBody,
  type KnowledgeBody,
  type PlanningBody,
  type ReportQueryBody,
  type RisksBody,
  type SummaryBody,
  type WorkloadBody,
} from './ai.schemas.js';

/**
 * The AI assistant (task 4.4), behind the `ai` feature flag (404 FEATURE_DISABLED when off) and `ai.use` held at some
 * scope (403 otherwise; each use-case then checks the exact scope of its context). Answers are never cached.
 */
@Controller('ai')
@RateLimit('ai')
@RequireFeature('ai')
@RequireAnyScope('ai.use')
export class AiController {
  constructor(
    private readonly assistant: AiAssistantService,
    private readonly proposals: AiProposalsService,
  ) {}

  @Post('assist/planning')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  planning(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(planningBody)) body: PlanningBody,
  ): Promise<AssistResponseDto> {
    return this.assistant.planning(actor, body);
  }

  @Post('assist/decomposition')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  decomposition(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(decompositionBody)) body: DecompositionBody,
  ): Promise<AssistResponseDto> {
    return this.assistant.decomposition(actor, body);
  }

  @Post('assist/risks')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  risks(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(risksBody)) body: RisksBody,
  ): Promise<AssistResponseDto> {
    return this.assistant.risks(actor, body);
  }

  @Post('assist/summary')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  summary(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(summaryBody)) body: SummaryBody,
  ): Promise<AssistResponseDto> {
    return this.assistant.summary(actor, body);
  }

  @Post('assist/content-draft')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  contentDraft(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(contentDraftBody)) body: ContentDraftBody,
  ): Promise<AssistResponseDto> {
    return this.assistant.contentDraft(actor, body);
  }

  @Post('assist/workload')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  workload(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(workloadBody)) body: WorkloadBody,
  ): Promise<AssistResponseDto> {
    return this.assistant.workload(actor, body);
  }

  @Post('assist/report-query')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reportQuery(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(reportQueryBody)) body: ReportQueryBody,
  ): Promise<AssistResponseDto> {
    return this.assistant.reportQuery(actor, body);
  }

  @Post('assist/knowledge')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  knowledge(
    @CurrentActor() actor: Actor,
    @Body(new ZodPipe(knowledgeBody)) body: KnowledgeBody,
  ): Promise<AssistResponseDto> {
    return this.assistant.knowledgeQuery(actor, body);
  }

  /** The caller's own proposals that are still waiting for a decision. */
  @Get('proposals')
  @Header('Cache-Control', 'no-store')
  listProposals(@CurrentActor() actor: Actor): Promise<ProposalDto[]> {
    return this.proposals.listPending(actor);
  }

  @Get('proposals/:id')
  @Header('Cache-Control', 'no-store')
  getProposal(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
  ): Promise<ProposalDto> {
    return this.proposals.get(actor, id);
  }

  /** Human approval of the exact action: the reviewed payload and its hash must match what was proposed. */
  @Post('proposals/:id/apply')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  apply(
    @CurrentActor() actor: Actor,
    @Param('id', UuidPipe) id: string,
    @Body(new ZodPipe(applyProposalBody)) body: ApplyProposalBody,
  ): Promise<ProposalDto> {
    return this.proposals.apply(actor, id, body);
  }

  @Post('proposals/:id/reject')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  reject(@CurrentActor() actor: Actor, @Param('id', UuidPipe) id: string): Promise<ProposalDto> {
    return this.proposals.reject(actor, id);
  }
}
