import { setTenantContext, type PrismaClient, type Tx } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AiRetentionJob } from './ai-retention/ai-retention.js';
import { silentLogger } from './logger.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// Task 4.3: the AI retention job purges stored prompts / outputs past the tenant's retention, closes abandoned
// reservations, never reads content, and stays inside each tenant.

let h: Harness;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const NOW = new Date('2027-03-15T12:00:00Z');
const DAY = 86_400_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const asTenant = <T>(db: PrismaClient, orgId: string, fn: (tx: Tx) => Promise<T>) =>
  db.$transaction(async (tx) => {
    await setTenantContext(tx, { orgId });
    return fn(tx);
  });

async function usage(
  orgId: string,
  createdAt: Date,
  over: Record<string, unknown> = {},
): Promise<string> {
  const row = await asTenant(h.appDb, orgId, (tx) =>
    tx.aiUsage.create({
      data: {
        organizationId: orgId,
        purpose: 'assistant.summary',
        permittedAction: 'read_only',
        kind: 'chat',
        provider: 'mock',
        model: 'mock-chat',
        reservedTokens: 100,
        status: 'settled',
        outcome: 'success',
        promptTokens: 10,
        completionTokens: 5,
        prompt: 'user: [EMAIL] asked',
        output: 'answer',
        settledAt: createdAt,
        createdAt,
        ...over,
      },
      select: { id: true },
    }),
  );
  return row.id;
}

const read = (orgId: string, id: string) =>
  asTenant(h.appDb, orgId, (tx) => tx.aiUsage.findFirstOrThrow({ where: { id } }));

const job = (db = h.workerDb) =>
  new AiRetentionJob({
    db,
    logger: silentLogger,
    options: { intervalMs: 60_000, batchSize: 500, pendingSeconds: 900 },
    clock: () => NOW,
  });

describe('AI retention job', () => {
  it('purges content past each tenant retention, keeps the metadata, and closes abandoned reservations', async () => {
    const seven = await h.newOrg();
    const dflt = await h.newOrg();
    await asTenant(h.appDb, seven, (tx) =>
      tx.aiPolicy.create({ data: { organizationId: seven, retentionDays: 7 } }),
    );

    const sevenOld = await usage(seven, ago(8 * DAY));
    const sevenFresh = await usage(seven, ago(6 * DAY));
    const dfltOld = await usage(dflt, ago(31 * DAY));
    const dfltFresh = await usage(dflt, ago(8 * DAY));
    const stalePending = await usage(dflt, ago(20 * 60_000), {
      status: 'pending',
      outcome: null,
      settledAt: null,
      prompt: null,
      output: null,
      promptTokens: 0,
      completionTokens: 0,
    });
    const livePending = await usage(dflt, ago(60_000), {
      status: 'pending',
      outcome: null,
      settledAt: null,
      prompt: null,
      output: null,
      promptTokens: 0,
      completionTokens: 0,
    });

    const r = await job().tick();
    expect(r.failed).toBe(0);
    expect(r.purged).toBeGreaterThanOrEqual(2);
    expect(r.abandoned).toBeGreaterThanOrEqual(1);

    expect(await read(seven, sevenOld)).toMatchObject({
      prompt: null,
      output: null,
      contentPurgedAt: NOW,
      outcome: 'success',
      promptTokens: 10,
      completionTokens: 5,
    });
    expect(await read(seven, sevenFresh)).toMatchObject({
      prompt: 'user: [EMAIL] asked',
      contentPurgedAt: null,
    });
    expect(await read(dflt, dfltOld)).toMatchObject({
      prompt: null,
      output: null,
      contentPurgedAt: NOW,
    });
    expect(await read(dflt, dfltFresh)).toMatchObject({
      prompt: 'user: [EMAIL] asked',
      contentPurgedAt: null,
    });
    expect(await read(dflt, stalePending)).toMatchObject({
      status: 'settled',
      outcome: 'abandoned',
      errorCode: 'abandoned',
      settledAt: NOW,
    });
    expect(await read(dflt, livePending)).toMatchObject({ status: 'pending', outcome: null });

    // Idempotent: a second scan finds nothing more for these tenants.
    const again = await job().tick();
    expect(again.failed).toBe(0);
    expect(await read(seven, sevenFresh)).toMatchObject({ contentPurgedAt: null });
  });

  it('keeps the prompts and outputs of a user under a legal hold, and purges them once it is released', async () => {
    const org = await h.newOrg();
    const admin = await h.factories.user();
    const held = await h.factories.user();
    const other = await h.factories.user();
    const adminMembership = await h.factories.membership(org, admin.id);
    await h.factories.membership(org, held.id);
    await h.factories.membership(org, other.id);
    const heldOld = await usage(org, ago(40 * DAY), { actorUserId: held.id });
    const otherOld = await usage(org, ago(40 * DAY), { actorUserId: other.id });
    const systemOld = await usage(org, ago(40 * DAY), { actorUserId: null });
    const hold = await asTenant(h.appDb, org, (tx) =>
      tx.legalHold.create({
        data: {
          organizationId: org,
          scope: 'user',
          userId: held.id,
          reason: 'litigation',
          placedByMembershipId: adminMembership.id,
        },
      }),
    );

    await job().tick();
    expect(await read(org, heldOld)).toMatchObject({
      prompt: 'user: [EMAIL] asked',
      contentPurgedAt: null,
    });
    expect(await read(org, otherOld)).toMatchObject({ prompt: null, contentPurgedAt: NOW });
    expect(await read(org, systemOld)).toMatchObject({ prompt: null, contentPurgedAt: NOW });

    await asTenant(h.appDb, org, (tx) =>
      tx.legalHold.update({
        where: { id: hold.id },
        data: {
          status: 'released',
          releasedAt: NOW,
          releasedByMembershipId: adminMembership.id,
          releaseReason: 'case closed',
        },
      }),
    );
    await job().tick();
    expect(await read(org, heldOld)).toMatchObject({ prompt: null, contentPurgedAt: NOW });
  });

  it('the worker role can null content but never read it, and only plan_worker may run the discovery', async () => {
    const org = await h.newOrg();
    await usage(org, ago(DAY));
    await expect(
      asTenant(h.workerDb, org, (tx) =>
        tx.aiUsage.findMany({ where: { organizationId: org }, select: { prompt: true } }),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      h.appDb.$queryRaw`SELECT * FROM plan_ai_retention_due(now(), 900, 10)`,
    ).rejects.toThrow(/permission denied/);
    await expect(
      h.workerDb.$queryRaw`SELECT * FROM plan_ai_retention_due(now(), 10, 10)`,
    ).rejects.toThrow(/p_pending_seconds/);
    // Outside a tenant context the worker sees no ledger rows at all (RLS).
    const rows = await h.workerDb.aiUsage.findMany({ select: { id: true } });
    expect(rows).toEqual([]);
  });

  it('runs as part of the worker runtime and stops cleanly', async () => {
    const rt = await h.start(h.config({ AI_RETENTION_INTERVAL_MS: '1000' }), undefined, false);
    expect(rt.aiRetention).toBeInstanceOf(AiRetentionJob);
    await expect(rt.aiRetention.tick()).resolves.toMatchObject({ failed: 0 });
    await h.stopAll();
  });
});
