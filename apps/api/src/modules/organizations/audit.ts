import type { Prisma, Tx } from '@plan/database';
import { withTenant, type PrismaClient } from '@plan/database';
import type { Actor } from './actor.js';

export interface ChangeRecord {
  /** Audit operation, e.g. `grant.create`. */
  operation: string;
  resourceType: string;
  resourceId: string | null;
  /** Before/after summary. Never secrets. */
  summary: Prisma.InputJsonValue;
  /** Outbox event type; omit for audit-only records. */
  eventType?: string;
  payload?: Prisma.InputJsonValue;
}

/** The channel columns of an audit row (`ui` unless the action came from MCP or the assistant). */
export function auditChannel(actor: Pick<Actor, 'channel' | 'clientName'>): {
  channel: 'ui' | 'mcp' | 'assistant';
  clientName: string | null;
} {
  return {
    channel: actor.channel ?? 'ui',
    clientName: actor.channel === 'mcp' && actor.clientName ? actor.clientName.slice(0, 60) : null,
  };
}

/**
 * Writes the audit row and the outbox event in the CALLER's transaction, so they commit
 * or roll back together with the change itself.
 */
export async function recordChange(tx: Tx, actor: Actor, change: ChangeRecord): Promise<void> {
  await tx.auditLog.create({
    data: {
      organizationId: actor.organizationId,
      actorUserId: actor.userId,
      operation: change.operation,
      resourceType: change.resourceType,
      resourceId: change.resourceId,
      summary: change.summary,
      outcome: 'success',
      correlationId: actor.correlationId ?? null,
      ...auditChannel(actor),
    },
  });
  if (change.eventType) {
    await tx.outboxEvent.create({
      data: {
        organizationId: actor.organizationId,
        eventType: change.eventType,
        resourceId: change.resourceId,
        payload: change.payload ?? change.summary,
        correlationId: actor.correlationId ?? null,
      },
    });
  }
}

/** Denied attempts are audited in their own transaction (the main one is rolled back / never opened). */
export async function recordDenied(
  db: PrismaClient,
  actor: Actor,
  change: Pick<ChangeRecord, 'operation' | 'resourceType' | 'resourceId' | 'summary'>,
): Promise<void> {
  try {
    await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.auditLog.create({
          data: {
            organizationId: actor.organizationId,
            actorUserId: actor.userId,
            operation: change.operation,
            resourceType: change.resourceType,
            resourceId: change.resourceId,
            summary: change.summary,
            outcome: 'denied',
            correlationId: actor.correlationId ?? null,
            ...auditChannel(actor),
          },
        }),
      { db },
    );
  } catch {
    // Auditing a denial must never turn the 403 into a 500.
  }
}
