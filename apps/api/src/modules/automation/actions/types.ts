import type { Tx } from '@plan/database';
import type { Permission } from '@plan/permissions';
import type { z } from 'zod';
import type { Actor } from '../../organizations/actor.js';
import type { TriggerSnapshot } from '../engine/template.js';

/** What an action is given when a run executes it. */
export interface ActionContext<I> {
  /**
   * The run identity, rebuilt from the database for THIS step (current grants, active membership, active
   * organization). Its correlation id is the run's: everything the action changes is traceable to the run, and an
   * event it causes starts child runs one level deeper (loop prevention).
   */
  actor: Actor;
  /** Validated by `inputSchema`. */
  input: I;
  /** Stable across retries and replays of the same step: pass it to anything that deduplicates. */
  idempotencyKey: string;
  run: { id: string; workflowId: string; correlationId: string; depth: number };
  trigger: TriggerSnapshot;
  now: Date;
  signal: AbortSignal;
  /**
   * Records the step as succeeded INSIDE the transaction that performs the side effect. An action whose effect is
   * not naturally idempotent (task.create, report.export) must call it there: the effect and the step record then
   * commit together, so a timeout, a lost connection after the commit or a concurrent attempt can never repeat it
   * (a second seal of the same idempotency key violates `workflow_actions_done_key` and rolls the effect back).
   */
  seal(tx: Tx, output: Record<string, unknown>): Promise<void>;
}

/**
 * One automation action (the registry contract shared with later tasks). `requiredPermission` is checked against
 * the run identity before every execution; the action's own service calls re-check resource scope (project, task,
 * report access) exactly as for an interactive request.
 */
export interface AutomationAction<I = unknown> {
  readonly key: string;
  readonly inputSchema: z.ZodType<I>;
  readonly requiredPermission: Permission;
  execute(ctx: ActionContext<I>): Promise<Record<string, unknown>>;
}
