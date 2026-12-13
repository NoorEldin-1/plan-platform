import { RUN_ERROR } from '../automation.errors.js';

/** Safe-execution limits of the engine (documented in docs/workflows.md). */
export const ENGINE_LIMITS = {
  /** A run started by an event that an automation caused is one level deeper; deeper chains are refused. */
  maxDepth: 5,
  /** Runs one workflow may start per minute (volume limit; runs above it are blocked, never executed). */
  maxRunsPerMinute: 30,
  /**
   * Runs one workflow may RECORD per minute from events and webhooks (intake cap, enforced by the outbox intake
   * trigger and the webhook endpoint). A burst beyond it is dropped instead of queued.
   */
  maxIntakePerMinute: 60,
  /** Wall-clock budget of one attempt of a run, all steps together. */
  runTimeLimitMs: 60_000,
  /** One step never waits longer than this. */
  stepTimeoutMs: 30_000,
  /** Attempts of one run (the first included) before it lands in the failed-run queue. */
  maxAttempts: 3,
  backoffBaseMs: 30_000,
  backoffMaxMs: 15 * 60_000,
  /** Extra lease on top of the time limit before a running run counts as abandoned. */
  leaseGraceMs: 30_000,
} as const;

export type ChainVerdict = { ok: true } | { ok: false; code: string; message: string };

/**
 * Loop prevention. `chain` holds the workflows ABOVE this run (the ones whose actions caused the triggering event,
 * outermost first). A workflow that is already in its own chain would re-trigger itself (A -> A, A -> B -> A, ...).
 */
export function chainVerdict(run: {
  workflowId: string;
  depth: number;
  chainWorkflowIds: readonly string[];
}): ChainVerdict {
  if (run.chainWorkflowIds.includes(run.workflowId))
    return {
      ok: false,
      code: RUN_ERROR.LOOP_DETECTED,
      message:
        'The workflow was triggered by its own actions (directly or through other workflows)',
    };
  if (run.depth > ENGINE_LIMITS.maxDepth)
    return {
      ok: false,
      code: RUN_ERROR.DEPTH_EXCEEDED,
      message: `Automation chains may be at most ${ENGINE_LIMITS.maxDepth} levels deep`,
    };
  return { ok: true };
}

/** Volume limit: true when the workflow already started `maxRunsPerMinute` runs in the last minute. */
export function overRateLimit(startedInLastMinute: number): boolean {
  return startedInLastMinute >= ENGINE_LIMITS.maxRunsPerMinute;
}

/** Exponential backoff before attempt `attempt + 1` (attempt is 1-based), capped. */
export function retryDelayMs(attempt: number): number {
  const exp = ENGINE_LIMITS.backoffBaseMs * 2 ** Math.max(0, attempt - 1);
  return Math.min(ENGINE_LIMITS.backoffMaxMs, exp);
}
