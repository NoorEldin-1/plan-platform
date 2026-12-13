export { AiModule } from './ai.module.js';
export {
  AiAssistantService,
  type AssistResponseDto,
  type CitationDto,
} from './ai.assistant.service.js';
export { AiProposalsService, PROPOSAL_TTL_MS, type ProposalDto } from './ai.proposals.service.js';
export { AiIndexRunner, INDEX_PAUSE_MS, type IndexTickResult } from './ai.index-runner.js';
export { AiRetrievalService, type RetrievalHit } from './ai.retrieval.service.js';
export { AI_FEATURE_ERROR } from './ai.schemas.js';
export { CAPABILITIES, type Capability } from './ai.tools.js';
