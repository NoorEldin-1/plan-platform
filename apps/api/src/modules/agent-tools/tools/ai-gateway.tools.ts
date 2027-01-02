import { putPolicyBody, usageQuery } from '../../ai-gateway/ai-gateway.schemas.js';
import { AiPolicyService } from '../../ai-gateway/ai-policy.service.js';
import { routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

/** The tenant AI policy and usage ledger (organization-level `ai.manage_policy`). */
export const AI_GATEWAY_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'get_ai_policy',
    module: 'ai-gateway',
    kind: 'read',
    sensitive: false,
    permission: 'ai.manage_policy',
    gate: 'org',
    route: 'GET /ai/policy',
    description:
      'Read the organization AI policy: allowed providers and models, budgets, retention, redaction, and its version.',
    input: routeInput({}),
    run: (actor) => svc(AiPolicyService).get(actor),
  }),
  tool({
    name: 'set_ai_policy',
    module: 'ai-gateway',
    kind: 'write',
    sensitive: true,
    approval: 'web',
    permission: 'ai.manage_policy',
    gate: 'org',
    route: 'PUT /ai/policy',
    description:
      'Replace the organization AI policy (all fields). Read it first with get_ai_policy and pass its version as expectedVersion.',
    input: routeInput({}, putPolicyBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], putPolicyBody);
      return svc(AiPolicyService).put(actor, rest);
    },
  }),
  tool({
    name: 'get_ai_usage',
    module: 'ai-gateway',
    kind: 'read',
    sensitive: false,
    permission: 'ai.manage_policy',
    gate: 'org',
    route: 'GET /ai/usage',
    description: 'Show this month AI usage against the budget and the latest usage ledger entries.',
    input: routeInput({}, usageQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], usageQuery);
      return svc(AiPolicyService).usage(actor, rest);
    },
  }),
];
