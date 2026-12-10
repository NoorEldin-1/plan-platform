import type { PrismaClient } from '@plan/database';
import type { ClaimResult, DeliveryLedger } from '@plan/notifications';
import { inTenant } from './tenant.js';

const LEDGER_HASH = 'delivery-ledger.v1';
/** An in-progress claim whose owner died is taken over after this long. */
export const CLAIM_LEASE_SECONDS = 300;
/** How long a delivered key is remembered (far beyond any retry horizon). */
export const SENT_RETENTION_DAYS = 30;

/**
 * Durable, tenant-scoped {@link DeliveryLedger} on `idempotency_keys`, so several worker processes (and
 * restarts) share one view of "this event was already delivered". Every operation is its own short
 * transaction under the event's tenant context. Not covered by any database: a crash between the relay
 * accepting a message and `markSent` can re-send once after the claim lease expires (e-mail has no
 * reconciliation API).
 */
export function createDbDeliveryLedger(db: PrismaClient, organizationId: string): DeliveryLedger {
  return {
    async claim(key): Promise<ClaimResult> {
      return inTenant(db, organizationId, async (tx) => {
        const won = await tx.$queryRaw<{ id: string }[]>`
          INSERT INTO idempotency_keys (organization_id, key, request_hash, response, created_at, expires_at)
          VALUES (${organizationId}::uuid, ${key}, ${LEDGER_HASH}, '{"state":"in_progress"}'::jsonb,
                  now(), now() + make_interval(secs => ${CLAIM_LEASE_SECONDS}::double precision))
          ON CONFLICT (organization_id, key) DO UPDATE
             SET response = EXCLUDED.response, created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at
           WHERE idempotency_keys.expires_at <= now()
          RETURNING id`;
        if (won.length > 0) return 'claimed';
        const rows = await tx.$queryRaw<{ state: string | null }[]>`
          SELECT response->>'state' AS state FROM idempotency_keys
           WHERE organization_id = ${organizationId}::uuid AND key = ${key}`;
        return rows[0]?.state === 'sent' ? 'already_sent' : 'in_progress';
      });
    },

    async markSent(key) {
      await inTenant(
        db,
        organizationId,
        (tx) =>
          tx.$executeRaw`
          UPDATE idempotency_keys
             SET response = '{"state":"sent"}'::jsonb, expires_at = now() + make_interval(days => ${SENT_RETENTION_DAYS}::int)
           WHERE organization_id = ${organizationId}::uuid AND key = ${key}`,
      );
    },

    async release(key) {
      await inTenant(
        db,
        organizationId,
        (tx) =>
          tx.$executeRaw`
          DELETE FROM idempotency_keys
           WHERE organization_id = ${organizationId}::uuid AND key = ${key}
             AND response->>'state' = 'in_progress'`,
      );
    },
  };
}
