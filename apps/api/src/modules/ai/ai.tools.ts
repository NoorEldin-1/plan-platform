import type { ToolDefinition } from '@plan/ai-sdk';
import { z } from 'zod';

/**
 * The AI use-cases and their typed tools (task 4.4). Every use-case offers the model exactly ONE tool; a call to any
 * other tool name is rejected (allowlist), and the arguments of the allowed tool are validated by its zod schema
 * before anything else happens. Tools never execute anything: proposal tools only produce a proposal that a human
 * applies through a separate endpoint; answer tools only shape the text returned to the caller.
 */
export const CAPABILITIES = [
  'planning',
  'decomposition',
  'risks',
  'summary',
  'content_draft',
  'workload',
  'report_query',
  'knowledge',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** What a proposal does when applied (executed through the existing domain services). */
export type ProposalAction = 'tasks.create' | 'risks.create' | 'content.create_draft';

const line = (max: number) => z.string().trim().min(1).max(max);
const text = (max: number) => z.string().trim().max(max);

const taskItem = z.strictObject({ title: line(200), description: text(2000) });

export const TOOL_ARGS = {
  planning: z.strictObject({
    summary: text(2000),
    tasks: z.array(taskItem).min(1).max(15),
  }),
  decomposition: z.strictObject({ tasks: z.array(taskItem).min(1).max(15) }),
  risks: z.strictObject({
    risks: z
      .array(
        z.strictObject({
          title: line(300),
          description: text(2000),
          probability: z.number().int().min(1).max(5),
          impact: z.number().int().min(1).max(5),
        }),
      )
      .min(1)
      .max(10),
  }),
  summary: z.strictObject({
    summary: line(4000),
    actionItems: z.array(line(300)).max(20),
  }),
  content_draft: z.strictObject({
    title: line(200),
    brief: text(4000),
    caption: text(4000),
  }),
  workload: z.strictObject({
    suggestions: z
      .array(z.strictObject({ text: line(500) }))
      .min(1)
      .max(10),
  }),
  // The report type list is fixed at runtime (the report registry); see reportQueryArgs().
  report_query: z.strictObject({ type: line(64) }),
  knowledge: z.strictObject({
    /** Passages copied from the sources; the server checks them, so an invented answer is not shown. */
    quotes: z
      .array(text(1000))
      .max(10)
      .describe(
        'Exact passages copied word for word from the sources that hold the answer; [] when none does',
      )
      .optional(),
    answer: line(4000),
    citations: z.array(z.number().int().min(1).max(50)).max(10),
  }),
} as const satisfies Record<Capability, z.ZodType>;

export type ToolArgs<C extends Capability> = z.output<(typeof TOOL_ARGS)[C]>;

export const TOOL_NAMES: Record<Capability, string> = {
  planning: 'propose_plan',
  decomposition: 'propose_subtasks',
  risks: 'propose_risks',
  summary: 'write_summary',
  content_draft: 'draft_content',
  workload: 'suggest_workload',
  report_query: 'choose_report',
  knowledge: 'answer_question',
};

const DESCRIPTIONS: Record<Capability, string> = {
  planning: 'Propose a project plan as a short summary and a list of tasks to create.',
  decomposition: 'Propose subtasks that decompose the given task.',
  risks: 'Propose risks for the project register with probability and impact from 1 to 5.',
  summary: 'Summarize the meeting notes or activity and list the action items.',
  content_draft: 'Draft a content post (title, brief and caption). It is saved as a draft only.',
  workload: 'Suggest workload rebalancing actions for the team.',
  report_query: 'Choose the report that answers the question.',
  knowledge: 'Answer the question from the numbered sources; cite them by number.',
};

/** Use-cases whose output is a proposal (applied by a human), and the action it performs. */
export const PROPOSAL_ACTION: Partial<Record<Capability, ProposalAction>> = {
  planning: 'tasks.create',
  decomposition: 'tasks.create',
  risks: 'risks.create',
  content_draft: 'content.create_draft',
};

function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const out = z.toJSONSchema(schema) as Record<string, unknown>;
  delete out.$schema;
  return out;
}

/** The report tool lists the report types that exist (the model can only pick one of them). */
export function reportQueryArgs(types: readonly string[]) {
  const [first, ...rest] = types;
  if (!first) throw new Error('no report types are registered');
  return z.strictObject({ type: z.enum([first, ...rest]) });
}

/** The single tool a use-case offers (its allowlist). */
export function toolFor(
  capability: Capability,
  reportTypes: readonly string[] = [],
): ToolDefinition {
  const schema =
    capability === 'report_query' ? reportQueryArgs(reportTypes) : TOOL_ARGS[capability];
  const parameters = jsonSchema(schema) as Record<string, unknown> & { properties?: object };
  return {
    name: TOOL_NAMES[capability],
    description: DESCRIPTIONS[capability],
    // Optional fields are asked for too: small models leave out what is not required.
    parameters: { ...parameters, required: Object.keys(parameters.properties ?? {}) },
  };
}

export interface ToolCallLike {
  name: string;
  arguments: Record<string, unknown>;
}

export type ToolOutcome<T> =
  | { ok: true; args: T; rejected: string[] }
  | { ok: false; reason: 'no_tool_call' | 'invalid_arguments'; rejected: string[] };

/**
 * Applies the allowlist and the typed schema to the model's tool calls. Calls to any tool other than the use-case's
 * own (for example a `delete_project` that a retrieved document talked the model into) are rejected and reported;
 * they are never executed. The first call to the allowed tool must validate, otherwise the answer is unusable.
 */
export function interpretToolCalls<T>(
  calls: readonly ToolCallLike[],
  allowedTool: string,
  schema: z.ZodType<T>,
): ToolOutcome<T> {
  const rejected = calls.filter((c) => c.name !== allowedTool).map((c) => c.name.slice(0, 100));
  const call = calls.find((c) => c.name === allowedTool);
  if (!call) return { ok: false, reason: 'no_tool_call', rejected };
  const parsed = schema.safeParse(call.arguments);
  if (!parsed.success) return { ok: false, reason: 'invalid_arguments', rejected };
  return { ok: true, args: parsed.data, rejected };
}
