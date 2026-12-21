import type { ToolDefinition } from '@plan/ai-sdk';
import { z } from 'zod';
import type { ToolDef } from '../agent-tools/index.js';

/** Tools inlined in every request (the most common needs); everything else is reached through find_tools/call_tool. */
export const CORE_TOOL_NAMES = [
  'whoami',
  'search',
  'list_my_tasks',
  'get_task',
  'get_project',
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
export function toJsonSchema(schema: z.ZodTypeAny): Record<string, unknown> {
  try {
    const out = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<
      string,
      unknown
    >;
    delete out.$schema;
    return out;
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
        'Search the other PLAN tools this user may use (by keywords such as "risk", "approve", "budget", "timesheet"). ' +
        'Returns names, descriptions and argument schemas; then use call_tool.',
      parameters: toJsonSchema(findArgs),
    },
    {
      name: CALL_TOOL,
      description:
        'Call a PLAN tool found with find_tools by its exact name with its arguments. Write tools are not run: they ' +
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
): { ok: true; tools: unknown[] } | { ok: false; message: string } {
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
      return { d, score };
    })
    .filter((x) => x.score > 0 || q.length === 0)
    .sort((a, b) => b.score - a.score || a.d.name.localeCompare(b.d.name))
    .slice(0, FIND_LIMIT);
  return {
    ok: true,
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
