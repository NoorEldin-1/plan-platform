import type { ToolCall, ToolDefinition } from '@plan/ai-sdk';
import { z } from 'zod';
import { findTool, maskArgs, type ToolDef } from '../agent-tools/index.js';

/** Tools inlined in every request (the most common needs); everything else is reached through find_tools/call_tool. */
export const CORE_TOOL_NAMES = [
  'whoami',
  'search',
  'list_my_tasks',
  'get_task',
  'get_project',
  'get_project_health',
  'list_risks',
  'list_projects',
  'list_my_approvals',
  'create_task',
  'add_comment',
  'log_time',
] as const;

export const FIND_TOOLS = 'find_tools';
export const CALL_TOOL = 'call_tool';
/** Most tools `find_tools` returns. */
export const FIND_LIMIT = 8;

const findArgs = z.strictObject({
  query: z.string().trim().min(1).max(200),
  module: z.string().trim().max(60).optional(),
});
const callArgs = z.strictObject({
  name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  args: z.record(z.string(), z.unknown()).optional(),
});

/** JSON Schema of a tool's input as the model sees it (input side, transforms ignored). */
const UUID_CORE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * Smaller schemas for the model (they are sent on every step, so they are most of the prompt cost): no
 * `additionalProperties: false`, UUID regexes become `format: uuid`, descriptions are cut to 160 characters.
 * Arguments are still validated with the full zod schema, so nothing is lost in checking.
 */
export function compact(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(compact);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === 'additionalProperties' && v === false) continue;
    if (k === 'pattern' && typeof v === 'string' && v.includes(UUID_CORE)) {
      out.format = 'uuid';
      continue;
    }
    if (k === 'description' && typeof v === 'string') {
      out[k] = v.length > 160 ? `${v.slice(0, 157)}...` : v;
      continue;
    }
    out[k] = compact(v);
  }
  return out;
}

export function toJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  try {
    const out = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<
      string,
      unknown
    >;
    delete out.$schema;
    return compact(out) as Record<string, unknown>;
  } catch {
    return { type: 'object' };
  }
}

function describe(def: ToolDef): string {
  const tag = def.kind === 'write' ? ' [write: prepared for the user to confirm]' : '';
  return `${def.description}${tag}`.slice(0, 1000);
}

/** The model-facing tool list for one request: the two meta tools plus the core tools this user may call. */
export function modelTools(permitted: readonly ToolDef[]): ToolDefinition[] {
  const byName = new Map(permitted.map((d) => [d.name, d]));
  const core = CORE_TOOL_NAMES.flatMap((n) => {
    const d = byName.get(n);
    return d ? [{ name: d.name, description: describe(d), parameters: toJsonSchema(d.input) }] : [];
  });
  return [
    {
      name: FIND_TOOLS,
      description:
        'Search the other Plane tools this user may use (by keywords such as "risk", "approve", "budget", "timesheet"). ' +
        'Returns names, descriptions and argument schemas; then use call_tool.',
      parameters: toJsonSchema(findArgs),
    },
    {
      name: CALL_TOOL,
      description:
        'Call a Plane tool found with find_tools by its exact name with its arguments. Write tools are not run: they ' +
        'are prepared as an action card that the user confirms.',
      parameters: toJsonSchema(callArgs),
    },
    ...core,
  ];
}

const words = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^a-z0-9\u0600-\u06ff]+/)
    .filter((w) => w.length > 1);

/** Keyword ranking of permitted tools for `find_tools` (name, module and description; singular/plural tolerant). */
/** Everyday verbs mapped to the verbs the tool names use (models search with the user's words). */
const SYNONYMS: Readonly<Record<string, string>> = {
  rename: 'update',
  edit: 'update',
  change: 'update',
  modify: 'update',
  move: 'update',
  remove: 'delete',
  erase: 'delete',
  make: 'create',
  schedule: 'timeline',
  gantt: 'timeline',
  team: 'member',
  people: 'member',
};

export function findTools(
  permitted: readonly ToolDef[],
  rawArgs: unknown,
): { ok: true; tools: unknown[]; note?: string } | { ok: false; message: string } {
  const parsed = findArgs.safeParse(rawArgs);
  if (!parsed.success) return { ok: false, message: 'find_tools needs a "query" text' };
  const q = words(parsed.data.query)
    .map((w) => w.replace(/s$/, ''))
    .flatMap((w) => (SYNONYMS[w] ? [w, SYNONYMS[w]] : [w]));
  const mod = parsed.data.module?.toLowerCase();
  const scored = permitted
    .filter((d) => !mod || d.module.toLowerCase() === mod)
    .map((d) => {
      const name = d.name.replace(/_/g, ' ');
      const hay = `${name} ${d.module} ${d.description}`.toLowerCase();
      let score = 0;
      for (const w of q) {
        if (name.includes(w)) score += 3;
        else if (d.module.toLowerCase().includes(w)) score += 2;
        else if (hay.includes(w)) score += 1;
      }
      // a tool whose whole name is the query ranks first; every extra word in the name (template, checklist, ...)
      // means a different kind of item and costs a point
      const nameWords = d.name.split('_');
      if (score > 0) {
        if (nameWords.every((n) => q.includes(n.replace(/s$/, '')))) score += 5;
        score -= nameWords.filter((n) => !q.includes(n.replace(/s$/, ''))).length;
      }
      return { d, score };
    })
    .filter((x) => x.score > 0 || q.length === 0)
    .sort((a, b) => b.score - a.score || a.d.name.localeCompare(b.d.name))
    .slice(0, FIND_LIMIT);
  const exact = scored.some(({ d }) =>
    d.name.split('_').every((n) => q.includes(n.replace(/s$/, ''))),
  );
  return {
    ok: true,
    ...(exact || q.length === 0
      ? {}
      : {
          note:
            'No tool does exactly this for this user. If none of these fits the request exactly, tell the user ' +
            'plainly that they cannot do it with their role; never offer an action on a different kind of item.',
        }),
    tools: scored.map(({ d }) => ({
      name: d.name,
      kind: d.kind,
      description: describe(d),
      parameters: toJsonSchema(d.input),
    })),
  };
}

/** Resolves a model tool call to the registry tool it targets (`call_tool` unwrapped). */
export function resolveCall(
  name: string,
  args: Record<string, unknown>,
):
  | { kind: 'find'; args: unknown }
  | { kind: 'tool'; name: string; args: unknown }
  | { kind: 'invalid' } {
  if (name === FIND_TOOLS) return { kind: 'find', args };
  if (name === CALL_TOOL) {
    const parsed = callArgs.safeParse(args);
    if (!parsed.success) return { kind: 'invalid' };
    return { kind: 'tool', name: parsed.data.name, args: parsed.data.args ?? {} };
  }
  return { kind: 'tool', name, args };
}

/** A model's tool call as it is stored: without secret arguments, also for a tool the assistant does not have. */
export function maskCallArguments(call: ToolCall): ToolCall {
  const target = resolveCall(call.name, call.arguments);
  if (target.kind !== 'tool') return call;
  const args = target.args as Record<string, unknown>;
  const masked = maskArgs(findTool(target.name), args);
  if (masked === args) return call;
  return {
    ...call,
    arguments: call.name === CALL_TOOL ? { ...call.arguments, args: masked } : masked,
  };
}

/**
 * Words in a write tool's name that mean a DIFFERENT kind of item than a plain task or project, with the words a
 * person would use for it. A prepared write must name that kind in the person's own message; otherwise the model
 * picked a neighbouring tool (e.g. delete_task_template for "delete task") and the card is refused.
 */
const ITEM_KINDS: Readonly<Record<string, readonly string[]>> = {
  template: ['template', 'قالب', 'قوالب', 'نموذج', 'نماذج'],
  checklist: ['checklist', 'check list', 'قائمة تحقق', 'قائمة التحقق', 'قائمة المراجعة', 'بند'],
  dependency: ['dependenc', 'depends', 'blocked by', 'تبعية', 'اعتماد', 'يعتمد'],
  milestone: ['milestone', 'معلم', 'مرحلة رئيسية', 'محطة'],
  phase: ['phase', 'مرحلة', 'مراحل'],
  deliverable: ['deliverable', 'مخرج', 'تسليم'],
  field: ['field', 'حقل', 'حقول'],
  custom: ['custom', 'مخصص'],
  bulk: ['bulk', 'all', 'several', 'many', 'tasks', 'جميع', 'كل', 'عدة', 'مهام'],
};

/** The item kinds a write tool acts on that the person's message does not mention (empty = the tool fits). */
export function unrequestedKinds(toolName: string, userText: string): string[] {
  const text = userText.toLowerCase();
  return toolName
    .split('_')
    .slice(1)
    .filter((w) => ITEM_KINDS[w] && !ITEM_KINDS[w]!.some((k) => text.includes(k)));
}
