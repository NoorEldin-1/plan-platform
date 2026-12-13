import { setTenantContext, type PrismaClient, type Tx } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { silentLogger } from './logger.js';
import { SupportAccessExpiryJob } from './support-access/support-access-expiry.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// Task 4.8a: the support-access expiry job closes lapsed grants as plan_worker (no table privilege, only the
// SECURITY DEFINER function), writes one audit row per closed grant in that grant's organization, and touches
// nothing else.

let h: Harness;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const NOW = new Date('2027-04-01T12:00:00Z');
const HOUR = 3_600_000;

const asTenant = <T>(db: PrismaClient, orgId: string, fn: (tx: Tx) => Promise<T>) =>
  db.$transaction(async (tx) => {
    await setTenantContext(tx, { orgId });
    return fn(tx);
  });

async function grant(
  orgId: string,
  operatorId: string,
  status: 'requested' | 'active',
  expiresAt: Date | null,
): Promise<string> {
  const row = await asTenant(h.systemDb, orgId, (tx) =>
    tx.supportAccessGrant.create({
      data: {
        organizationId: orgId,
        requestedByUserId: operatorId,
        reason: 'worker test',
        requestedScope: ['project.read'],
        requestedHours: 4,
        status,
        ...(status === 'active'
          ? {
              scope: ['project.read'],
              decidedByUserId: operatorId,
              decidedAt: new Date((expiresAt as Date).getTime() - 2 * HOUR),
              expiresAt,
            }
          : {}),
      },
      select: { id: true },
    }),
  );
  return row.id;
}

const statusOf = (orgId: string, id: string) =>
  asTenant(h.systemDb, orgId, (tx) =>
    tx.supportAccessGrant.findFirstOrThrow({
      where: { id },
      select: { status: true, endedAt: true },
    }),
  );
const auditRows = (orgId: string) =>
  asTenant(h.systemDb, orgId, (tx) =>
    tx.auditLog.findMany({ where: { operation: 'support_access.expired' } }),
  );

describe('SupportAccessExpiryJob', () => {
  it('closes lapsed grants in every organization and audits each in its own tenant', async () => {
    const [orgA, orgB] = [await h.newOrg(), await h.newOrg()];
    const [opA, opB] = [
      await h.factories.user({ displayName: 'Operator A' }),
      await h.factories.user({ displayName: 'Operator B' }),
    ];
    const lapsedA = await grant(orgA, opA.id, 'active', new Date(NOW.getTime() - 60_000));
    const lapsedB = await grant(orgB, opB.id, 'active', new Date(NOW.getTime() - HOUR));
    const running = await grant(orgA, opB.id, 'active', new Date(NOW.getTime() + HOUR));
    const pending = await grant(orgB, opA.id, 'requested', null);

    const job = new SupportAccessExpiryJob({
      db: h.workerDb,
      logger: silentLogger,
      options: { intervalMs: 60_000, batchSize: 100 },
      clock: () => NOW,
    });
    expect(await job.tick()).toBeGreaterThanOrEqual(2);

    expect(await statusOf(orgA, lapsedA)).toEqual({ status: 'expired', endedAt: NOW });
    expect(await statusOf(orgB, lapsedB)).toEqual({ status: 'expired', endedAt: NOW });
    expect((await statusOf(orgA, running)).status).toBe('active');
    expect((await statusOf(orgB, pending)).status).toBe('requested');

    const a = await auditRows(orgA);
    const b = await auditRows(orgB);
    expect(a.map((r) => r.resourceId)).toEqual([lapsedA]);
    expect(b.map((r) => r.resourceId)).toEqual([lapsedB]);
    expect(a[0]).toMatchObject({
      organizationId: orgA,
      actorUserId: null,
      resourceType: 'support_access_grant',
      summary: expect.objectContaining({ grantId: lapsedA, requestedByUserId: opA.id }),
    });

    // Idempotent: a second pass closes nothing more and writes no further audit rows.
    expect(await job.tick()).toBe(0);
    expect(await auditRows(orgA)).toHaveLength(1);
  });

  it('the worker role reaches the grants only through the function', async () => {
    const orgId = await h.newOrg();
    await expect(
      asTenant(h.workerDb, orgId, (tx) => tx.supportAccessGrant.findMany()),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      h.workerDb.$queryRaw`SELECT plan_support_access_expire(${NOW}::timestamptz, 0::int)`,
    ).rejects.toThrow(/p_limit must be between 1 and 500/);
  });

  it('runs on its own loop and stops cleanly', async () => {
    const job = new SupportAccessExpiryJob({
      db: h.workerDb,
      logger: silentLogger,
      options: { intervalMs: 1000, batchSize: 10 },
    });
    job.start();
    await job.stop();
  });
});
