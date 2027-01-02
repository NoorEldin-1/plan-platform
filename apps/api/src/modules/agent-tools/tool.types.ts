import type { z } from 'zod';
import type { Actor } from '../organizations/actor.js';

/** Who is calling a tool: an external MCP client or the in-app Plan Assistant. Written to the audit row. */
export interface ToolContext {
  channel: 'mcp' | 'assistant';
  /** MCP `initialize.clientInfo.name` (at most 60 characters), e.g. "claude-ai". */
  clientName?: string;
  /** The caller's sign-in proved a second factor. Absent counts as no (an access token never proves one). */
  mfa?: boolean;
}

/**
 * How the route the tool mirrors gates the caller before the service runs (the service always checks the exact
 * scope afterwards):
 *  - `any`  (`@RequireAnyScope`): the permission is held at SOME scope (default),
 *  - `task` (`@RequireTaskScope`): like `any`, but participant-only grants count,
 *  - `org`  (`@RequirePermission` without a resolver): the permission is held on the organization.
 */
export type ToolGate = 'any' | 'task' | 'org';

/** One user action, exposed to MCP clients and to the assistant. Mirrors exactly one controller route. */
export interface ToolDef<I extends z.ZodTypeAny = z.ZodTypeAny> {
  /** snake_case, unique, e.g. `create_task`. */
  name: string;
  /** Owning API module (directory under `apps/api/src/modules`), e.g. `tasks`. */
  module: string;
  kind: 'read' | 'write';
  /** Needs an explicit confirmation even on MCP (org admin, roles, members, budgets, publishing, archive, ...). */
  sensitive: boolean;
  /** The SAME key the controller route requires (the first one when the route accepts several); null = service checks. */
  permission: string | null;
  /** The route's other accepted permissions (any-of), when it has more than one. */
  alsoAccepts?: readonly string[];
  /** Where the tool exists; default: for MCP clients and for the assistant. Elsewhere it is unknown. */
  channels?: readonly ToolContext['channel'][];
  /** Arguments that are secrets: never shown in a summary and never stored. */
  secretArgs?: readonly string[];
  /**
   * Over MCP the person approves the exact call in Plane before it runs (`mcp_action_approvals`): for what cannot be
   * taken back or gives access away. A function decides by the arguments. The assistant has its action card.
   */
  approval?: 'web' | ((args: Record<string, unknown>) => boolean);
  /** Asks a model (costs money): counted in the per-user `ai` limit, also over MCP. */
  usesAi?: boolean;
  /** Coarse gate of the route; default `any`. */
  gate?: ToolGate;
  /** The controller route this tool mirrors, e.g. `POST /projects/:projectId/tasks` (no `/api/v1`). */
  route: string;
  /** English, one or two sentences, for models. */
  description: string;
  /** The controller's zod schema (path parameters merged in) wherever one exists. */
  input: I;
  run(actor: Actor, args: z.output<I>, ctx: ToolContext): Promise<unknown>;
}

export type ToolErrorCode =
  | 'FORBIDDEN'
  | 'MFA_REQUIRED'
  | 'NOT_FOUND'
  | 'VALIDATION'
  | 'CONFLICT'
  | 'FEATURE_DISABLED'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE';

export type ToolResult =
  | { ok: true; data: unknown; truncated: boolean }
  | { ok: false; code: ToolErrorCode; message: string };
