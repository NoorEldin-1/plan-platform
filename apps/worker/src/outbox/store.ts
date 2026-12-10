import type { PrismaClient } from '@plan/database';
import { inTenant } from '../tenant.js';
import type { ClaimOptions, OutboxRecord, OutboxStore } from './types.js';

interface ClaimedRow {
  id: string;
  organization_id: string;
  event_type: string;
  resource_id: string | null;
  revision: number;
  schema_version: number;
  payload: unknown;
  correlation_id: string | null;
  attempts: number;
  created_at: Date | string;
}

const toRecord = (r: ClaimedRow): OutboxRecord => ({
  id: r.id,
  organizationId: r.organization_id,
  eventType: r.event_type,
  resourceId: r.resource_id,
  revision: r.revision,
  schemaVersion: r.schema_version,
  payload: r.payload,
  correlationId: r.correlation_id,
  attempts: r.attempts,
  createdAt: new Date(r.created_at),
});

/** Prisma implementation over the runtime role (plan_app). */
export function createPrismaOutboxStore(db: PrismaClient): OutboxStore {
  return {
    async claim({ limit, leaseSeconds, maxAttempts }: ClaimOptions) {
      // The only cross-tenant statement the worker issues (see migration 20261210000400_outbox_dispatch).
      const rows = await db.$queryRaw<ClaimedRow[]>`
        SELECT id, organization_id, event_type, resource_id, revision, schema_version, payload,
               correlation_id, attempts, created_at
          FROM plan_outbox_claim(${limit}::int, ${leaseSeconds}::int, ${maxAttempts}::int)`;
      return rows.map(toRecord);
    },

    async load(organizationId, id) {
      const row = await inTenant(db, organizationId, (tx) =>
        tx.outboxEvent.findFirst({
          where: { id, organizationId, dispatchedAt: null, deadLetteredAt: null },
        }),
      );
      return row
        ? {
            id: row.id,
            organizationId: row.organizationId,
            eventType: row.eventType,
            resourceId: row.resourceId,
            revision: row.revision,
            schemaVersion: row.schemaVersion,
            payload: row.payload,
            correlationId: row.correlationId,
            attempts: row.attempts,
            createdAt: row.createdAt,
          }
        : null;
    },

    async markDispatched(organizationId, id) {
      const res = await inTenant(db, organizationId, (tx) =>
        tx.outboxEvent.updateMany({
          where: { id, organizationId, dispatchedAt: null, deadLetteredAt: null },
          data: { dispatchedAt: new Date(), lastError: null },
        }),
      );
      return res.count === 1;
    },

    async scheduleRetry(organizationId, id, error, availableAt) {
      await inTenant(db, organizationId, (tx) =>
        tx.outboxEvent.updateMany({
          where: { id, organizationId, dispatchedAt: null, deadLetteredAt: null },
          data: { lastError: error, availableAt },
        }),
      );
    },

    async deadLetter(organizationId, id, error) {
      await inTenant(db, organizationId, (tx) =>
        tx.outboxEvent.updateMany({
          where: { id, organizationId, dispatchedAt: null, deadLetteredAt: null },
          data: { lastError: error, deadLetteredAt: new Date() },
        }),
      );
    },

    async release(organizationId, id, delayMs, error) {
      await inTenant(db, organizationId, async (tx) => {
        await tx.$executeRaw`
          UPDATE outbox_events
             SET attempts = GREATEST(attempts - 1, 0),
                 available_at = now() + make_interval(secs => ${delayMs / 1000}::double precision),
                 last_error = ${error}
           WHERE id = ${id}::uuid AND organization_id = ${organizationId}::uuid
             AND dispatched_at IS NULL AND dead_lettered_at IS NULL`;
      });
    },
  };
}
