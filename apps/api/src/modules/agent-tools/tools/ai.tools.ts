import { AiAssistantService } from '../../ai/ai.assistant.service.js';
import { AiProposalsService } from '../../ai/ai.proposals.service.js';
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
} from '../../ai/ai.schemas.js';
import { analysisBody, ProjectAnalysisService } from '../../ai/project-analysis.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const projectId = idParam('Project id (use search or list_my_projects to find it)');
const proposalId = idParam('AI proposal id (use list_ai_proposals to find it)');

/**
 * AI assistance (task 4.4): the use-case endpoints and the proposals a person reviews before anything is applied.
 * Every route sits behind the `ai` feature flag and `ai.use` held at some scope (class-level on the controller).
 */
export const AI_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'analyze_project',
    module: 'ai',
    kind: 'read',
    sensitive: false,
    usesAi: true,
    permission: 'project.read',
    route: 'POST /projects/:id/analysis',
    description:
      'Analyse one project: status summary, top 3 risks with an action each, the reasons it is late and the next steps. Changes nothing. Works without AI too (source "rules").',
    input: routeInput({ id: projectId }, analysisBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, ['id'], analysisBody);
      return svc(ProjectAnalysisService).analyze(actor, args.id.toLowerCase(), rest);
    },
  }),
  tool({
    name: 'ai_assist_planning',
    module: 'ai',
    kind: 'write',
    sensitive: false,
    usesAi: true,
    permission: 'ai.use',
    route: 'POST /ai/assist/planning',
    description:
      'Ask the built-in AI for a project plan suggestion (phases, milestones, tasks). Needs projectId (uuid) and a prompt; may return a proposal to review.',
    input: routeInput({}, planningBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], planningBody);
      return svc(AiAssistantService).planning(actor, rest);
    },
  }),
  tool({
    name: 'ai_assist_decomposition',
    module: 'ai',
    kind: 'write',
    sensitive: false,
    usesAi: true,
    permission: 'ai.use',
    route: 'POST /ai/assist/decomposition',
    description:
      'Ask the built-in AI to break a task into subtasks. Needs taskId (uuid); prompt optional; may return a proposal to review.',
    input: routeInput({}, decompositionBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], decompositionBody);
      return svc(AiAssistantService).decomposition(actor, rest);
    },
  }),
  tool({
    name: 'ai_assist_risks',
    module: 'ai',
    kind: 'write',
    sensitive: false,
    usesAi: true,
    permission: 'ai.use',
    route: 'POST /ai/assist/risks',
    description:
      'Ask the built-in AI to spot risks in a project. Needs projectId (uuid); prompt optional.',
    input: routeInput({}, risksBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], risksBody);
      return svc(AiAssistantService).risks(actor, rest);
    },
  }),
  tool({
    name: 'ai_assist_summary',
    module: 'ai',
    kind: 'write',
    sensitive: false,
    usesAi: true,
    permission: 'ai.use',
    route: 'POST /ai/assist/summary',
    description:
      'Ask the built-in AI to summarize meeting notes and/or the recent activity of a project. Give notes, projectId (uuid) or both.',
    input: routeInput({}, summaryBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], summaryBody);
      return svc(AiAssistantService).summary(actor, rest);
    },
  }),
  tool({
    name: 'ai_assist_content_draft',
    module: 'ai',
    kind: 'write',
    sensitive: false,
    usesAi: true,
    permission: 'ai.use',
    route: 'POST /ai/assist/content-draft',
    description:
      'Ask the built-in AI to draft social content for a brand. Needs brandId (uuid, list_brands) and a prompt; campaignId optional.',
    input: routeInput({}, contentDraftBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], contentDraftBody);
      return svc(AiAssistantService).contentDraft(actor, rest);
    },
  }),
  tool({
    name: 'ai_assist_workload',
    module: 'ai',
    kind: 'write',
    sensitive: false,
    usesAi: true,
    permission: 'ai.use',
    route: 'POST /ai/assist/workload',
    description:
      'Ask the built-in AI for workload balancing advice on a project. Needs projectId (uuid); prompt optional.',
    input: routeInput({}, workloadBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], workloadBody);
      return svc(AiAssistantService).workload(actor, rest);
    },
  }),
  tool({
    name: 'ai_assist_report_query',
    module: 'ai',
    kind: 'write',
    sensitive: false,
    usesAi: true,
    permission: 'ai.use',
    route: 'POST /ai/assist/report-query',
    description:
      'Ask the built-in AI a reporting question in plain words; from/to are YYYY-MM-DD, projectId (uuid) optional.',
    input: routeInput({}, reportQueryBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], reportQueryBody);
      return svc(AiAssistantService).reportQuery(actor, rest);
    },
  }),
  tool({
    name: 'ai_assist_knowledge',
    module: 'ai',
    kind: 'write',
    sensitive: false,
    usesAi: true,
    permission: 'ai.use',
    route: 'POST /ai/assist/knowledge',
    description:
      'Ask the built-in AI a question answered from the knowledge base the user can read; projectId (uuid) optional.',
    input: routeInput({}, knowledgeBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], knowledgeBody);
      return svc(AiAssistantService).knowledgeQuery(actor, rest);
    },
  }),
  tool({
    name: 'list_ai_proposals',
    module: 'ai',
    kind: 'read',
    sensitive: false,
    permission: 'ai.use',
    route: 'GET /ai/proposals',
    description:
      'List your own AI proposals that are still waiting for a decision (apply or reject).',
    input: routeInput({}),
    run: (actor) => svc(AiProposalsService).listPending(actor),
  }),
  tool({
    name: 'get_ai_proposal',
    module: 'ai',
    kind: 'read',
    sensitive: false,
    permission: 'ai.use',
    route: 'GET /ai/proposals/:id',
    description:
      'Read one AI proposal: the exact action, its payload and payloadHash (needed to apply it).',
    input: routeInput({ id: proposalId }),
    run: (actor, args) => svc(AiProposalsService).get(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'apply_ai_proposal',
    module: 'ai',
    kind: 'write',
    sensitive: true,
    permission: 'ai.use',
    route: 'POST /ai/proposals/:id/apply',
    description:
      'Apply an AI proposal after review. Pass the exact payload and payloadHash from get_ai_proposal; changes are made as you.',
    input: routeInput({ id: proposalId }, applyProposalBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], applyProposalBody);
      return svc(AiProposalsService).apply(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'reject_ai_proposal',
    module: 'ai',
    kind: 'write',
    sensitive: false,
    permission: 'ai.use',
    route: 'POST /ai/proposals/:id/reject',
    description: 'Reject an AI proposal so nothing is applied.',
    input: routeInput({ id: proposalId }),
    run: (actor, args) => svc(AiProposalsService).reject(actor, args.id.toLowerCase()),
  }),
];
