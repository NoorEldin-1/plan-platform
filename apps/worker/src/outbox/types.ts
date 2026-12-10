/** An `outbox_events` row as the worker sees it. */
export interface OutboxRecord {
  id: string;
  organizationId: string;
  eventType: string;
  resourceId: string | null;
  revision: number;
  schemaVersion: number;
  payload: unknown;
  correlationId: string | null;
  /** Includes the claim that produced this record. */
  attempts: number;
  createdAt: Date;
}

export interface ClaimOptions {
  limit: number;
  leaseSeconds: number;
  maxAttempts: number;
}

/**
 * Persistence port of the dispatcher. The database is the source of truth for event state (ADR-003): the
 * queue only carries "please handle event X of tenant Y".
 */
export interface OutboxStore {
  /** Cross-tenant: atomically claims due events (FOR UPDATE SKIP LOCKED, leased). */
  claim(options: ClaimOptions): Promise<OutboxRecord[]>;
  /** Tenant-scoped: the event if it is still undelivered and not dead-lettered. */
  load(organizationId: string, id: string): Promise<OutboxRecord | null>;
  /** True when this call performed the transition. */
  markDispatched(organizationId: string, id: string): Promise<boolean>;
  /** Failed attempt: due again at `availableAt`. */
  scheduleRetry(
    organizationId: string,
    id: string,
    error: string,
    availableAt: Date,
  ): Promise<void>;
  /** Terminal failure. */
  deadLetter(organizationId: string, id: string, error: string): Promise<void>;
  /** The queue refused the job: undo the claim's attempt so an outage never burns delivery attempts. */
  release(organizationId: string, id: string, delayMs: number, error: string): Promise<void>;
}

/** What travels through BullMQ: identifiers only, never the payload (which may hold sealed secrets). */
export interface OutboxJob {
  eventId: string;
  organizationId: string;
  eventType: string;
  attempt: number;
}

export interface JobSink {
  enqueue(job: OutboxJob): Promise<void>;
}
