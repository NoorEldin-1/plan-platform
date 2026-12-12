import type { RequestStatus, TerminalStatus } from './types.js';

/** Reference to the resource an approval request is about. */
export interface ResourceRef {
  organizationId: string;
  resourceType: string;
  resourceId: string;
}

/** What a hook reports about the live resource (used for stale-revision protection). */
export interface ResourceSnapshot {
  /** The resource's CURRENT revision. */
  revision: number;
  /** Optional extra request data the resource wants evaluated by conditional steps (e.g. budget). */
  data?: Record<string, unknown>;
  /**
   * Where the resource lives. Role approvers are then also resolved from grants at this workspace / project
   * (besides organization and the submitter's department). When a hook provides a snapshot, THIS is the only
   * source of scope: a `workspaceId` / `projectId` typed by the submitter is discarded.
   */
  scope?: { workspaceId?: string | null; projectId?: string | null };
}

export interface SubmissionContext<Tx> extends ResourceRef {
  tx: Tx;
  /** Revision the submitter claims to submit. */
  resourceRevision: number;
  submitterMembershipId: string;
  templateKey: string;
}

export interface OutcomeContext<Tx> extends ResourceRef {
  /** The business transaction. Writes made here commit or roll back WITH the decision. */
  tx: Tx;
  requestId: string;
  /** Final status of the request. Only `approved` may release work. */
  outcome: TerminalStatus;
  /** Revision the request froze; the hook MUST NOT release a resource that moved past it. */
  resourceRevision: number;
  templateKey: string;
  templateVersion: number;
  /** Member who made the closing decision (or cancelled). Null for an auto-approved request. */
  actorMembershipId: string | null;
  reason: string | null;
  data: Record<string, unknown>;
  occurredAt: Date;
}

/**
 * Contract between the approval engine and a resource module (tasks 2.3, timesheets, ...).
 *
 * Every method runs inside the same database transaction as the decision and its outbox record:
 * if a hook throws, NOTHING is committed (the decision is not recorded either). Hooks must be
 * idempotent with respect to (requestId, outcome) because consumers may be retried.
 */
export interface ResourceTransitionHook<Tx = unknown> {
  /** The resource type this hook serves; must equal the template's resourceType. */
  readonly resourceType: string;

  /**
   * Reads the live resource. Returns null when it does not exist in the organization.
   * Used at submission (revision must match) and before a final approval is applied
   * (a resource that moved past the frozen revision supersedes the request instead).
   */
  getSnapshot?(tx: Tx, ref: ResourceRef): Promise<ResourceSnapshot | null>;

  /** Optional veto at submission (e.g. "task must be in Review"). Throw to refuse. */
  beforeSubmit?(ctx: SubmissionContext<Tx>): Promise<void>;

  /** Applies the business transition for a terminal outcome. */
  onOutcome(ctx: OutcomeContext<Tx>): Promise<void>;
}

/** Registry of hooks by resource type. A module registers its hook once at startup. */
export class ResourceHookRegistry<Tx = unknown> {
  private readonly hooks = new Map<string, ResourceTransitionHook<Tx>>();

  register(hook: ResourceTransitionHook<Tx>): void {
    if (!hook.resourceType.trim()) throw new Error('A hook needs a resourceType');
    if (this.hooks.has(hook.resourceType)) {
      throw new Error(`A hook for resource type "${hook.resourceType}" is already registered`);
    }
    this.hooks.set(hook.resourceType, hook);
  }

  get(resourceType: string): ResourceTransitionHook<Tx> | undefined {
    return this.hooks.get(resourceType);
  }

  has(resourceType: string): boolean {
    return this.hooks.has(resourceType);
  }

  list(): string[] {
    return [...this.hooks.keys()].sort();
  }
}

export type { RequestStatus };
