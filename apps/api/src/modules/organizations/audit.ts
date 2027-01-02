import { AsyncLocalStorage } from 'node:async_hooks';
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

type ChannelSource = Pick<Actor, 'channel' | 'clientName'>;

/**
 * The channel of the action being run (VIDEO-11). The tool runner sets it around a tool call, so rows written deeper
 * in the same call chain by code that only has a membership id or a synthetic actor (approval outcome hooks, change
 * request appliers, gate submissions) still carry the channel and client name of the person who acted.
 */
const currentChannel = new AsyncLocalStorage<ChannelSource>();

/** Runs `fn` with `source` as the channel of every audit row written inside it that has none of its own. */
export function runWithAuditChannel<T>(source: ChannelSource, fn: () => Promise<T>): Promise<T> {
  return currentChannel.run({ channel: source.channel, clientName: source.clientName }, fn);
}

/**
 * The channel columns of an audit row (`ui` unless the action came from MCP or the assistant). An actor with its own
 * channel wins; otherwise (a derived row, a synthetic actor) the channel of the running tool call is used.
 */
export function auditChannel(actor: ChannelSource = {}): {
  channel: 'ui' | 'mcp' | 'assistant';
  clientName: string | null;
} {
  const src = actor.channel ? actor : (currentChannel.getStore() ?? actor);
  return {
    channel: src.channel ?? 'ui',
    clientName: src.channel === 'mcp' && src.clientName ? src.clientName.slice(0, 60) : null,
  };
}

/**
 * Writes the audit row and the outbox event in the CALLER's transaction, so they commit
 * or roll back together with the change itself.
 */
export async function recordChange(
  tx: Tx,
  actor: Pick<Actor, 'organizationId' | 'userId' | 'correlationId'> & ChannelSource,
  change: ChangeRecord,
): Promise<void> {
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
