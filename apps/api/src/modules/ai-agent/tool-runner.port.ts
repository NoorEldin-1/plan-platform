import type { z } from 'zod';
import type { Actor } from '../organizations/actor.js';

// TEMPORARY local copy of the shared tool-layer contract (design §2.1, plan Task M1 "Interfaces (Produces)").
// When `apps/api/src/modules/agent-tools` lands on main this file and `tool-runner.stub.ts` are deleted and the
// imports point at `../agent-tools/index.js`.

export type ToolErrorCode =
  'FORBIDDEN' | 'NOT_FOUND' | 'VALIDATION' | 'CONFLICT' | 'FEATURE_DISABLED' | 'RATE_LIMITED';

export interface ToolContext {
  channel: 'mcp' | 'assistant';
  clientName?: string;
}

export interface ToolDef<I extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  module: string;
  kind: 'read' | 'write';
  sensitive: boolean;
  permission: string | null;
  route: string;
  description: string;
  input: I;
  run(actor: Actor, args: z.output<I>, ctx: ToolContext): Promise<unknown>;
}

export type ToolRunResult =
  | { ok: true; data: unknown; truncated: boolean }
  | { ok: false; code: ToolErrorCode; message: string };

export interface ToolRunnerLike {
  list(actor: Actor): Promise<ToolDef[]>;
  run(actor: Actor, name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolRunResult>;
}

/** Injection token of the runner the assistant uses. */
export const AGENT_TOOL_RUNNER = Symbol.for('plan:ai-agent:tool-runner');
