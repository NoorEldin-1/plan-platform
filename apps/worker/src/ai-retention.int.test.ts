import { randomUUID } from 'node:crypto';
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

  it('empties the payload of decided or expired AI proposals after the retention (0 = right away), keeping the row', async () => {
    const user = await h.factories.user();
    const keep = await h.newOrg(); // default 30 days
    const zero = await h.newOrg();
    await asTenant(h.appDb, zero, (tx) =>
      tx.aiPolicy.create({ data: { organizationId: zero, retentionDays: 0 } }),
    );
    const proposal = (
      orgId: string,
      over: { status: string; createdAt: Date; decidedAt: Date | null; expiresAt: Date },
    ) =>
      asTenant(h.appDb, orgId, async (tx) => {
        const row = await tx.aiProposal.create({
          data: {
            organizationId: orgId,
            actorUserId: user.id,
            capability: 'planning',
            action: 'tasks.create',
            targetType: 'project',
            targetId: randomUUID(),
            payload: { tasks: [{ title: 'Secret plan', description: 'model output' }] },
            payloadHash: 'a'.repeat(64),
            resourceVersions: [],
            ...over,
          },
          select: { id: true },
        });
        return row.id;
      });
    const read = (orgId: string, id: string) =>
      asTenant(h.appDb, orgId, (tx) => tx.aiProposal.findFirstOrThrow({ where: { id } }));

    const old = ago(40 * DAY);
    const applied40 = await proposal(keep, {
      status: 'applied',
      createdAt: old,
      decidedAt: ago(39 * DAY),
      expiresAt: new Date(old.getTime() + 1_800_000),
    });
    const applied5 = await proposal(keep, {
      status: 'applied',
      createdAt: ago(5 * DAY),
      decidedAt: ago(5 * DAY),
      expiresAt: new Date(ago(5 * DAY).getTime() + 1_800_000),
    });
    const expired40 = await proposal(keep, {
      status: 'pending',
      createdAt: old,
      decidedAt: null,
      expiresAt: new Date(old.getTime() + 1_800_000),
    });
    const livePending = await proposal(zero, {
      status: 'pending',
      createdAt: ago(60_000),
      decidedAt: null,
      expiresAt: new Date(NOW.getTime() + 1_800_000),
    });
    const rejectedZero = await proposal(zero, {
      status: 'rejected',
      createdAt: ago(60_000),
      decidedAt: ago(30_000),
      expiresAt: new Date(NOW.getTime() + 1_800_000),
    });

    const r = await job().tick();
    expect(r.failed).toBe(0);
    expect(r.proposals).toBeGreaterThanOrEqual(3);

    for (const [org, id] of [
      [keep, applied40],
      [keep, expired40],
      [zero, rejectedZero],
    ] as const) {
      expect(await read(org, id)).toMatchObject({ payload: {}, payloadPurgedAt: NOW });
    }
    // The row stays as the audit trail.
    expect(await read(keep, applied40)).toMatchObject({
      status: 'applied',
      action: 'tasks.create',
      payloadHash: 'a'.repeat(64),
    });
    // Inside the retention, or still waiting for its decision: untouched.
    expect(await read(keep, applied5)).toMatchObject({ payloadPurgedAt: null });
    expect((await read(keep, applied5)).payload).toMatchObject({
      tasks: [{ title: 'Secret plan' }],
    });
    expect(await read(zero, livePending)).toMatchObject({ payloadPurgedAt: null });

    // Idempotent, and the worker can empty the payload but never read it.
    expect((await job().tick()).proposals).toBe(0);
    await expect(
      asTenant(h.workerDb, keep, (tx) =>
        tx.aiProposal.findMany({ where: { organizationId: keep }, select: { payload: true } }),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('deletes idle assistant conversations (messages and actions too) after the retention, never within one hour', async () => {
    const org = await h.newOrg();
    const zero = await h.newOrg();
    await asTenant(h.appDb, zero, (tx) =>
      tx.aiPolicy.create({ data: { organizationId: zero, retentionDays: 0 } }),
    );
    const user = await h.factories.user();
    await h.factories.membership(org, user.id);
    await h.factories.membership(zero, user.id);
    const asUser = <T>(orgId: string, fn: (tx: Tx) => Promise<T>) =>
      h.appDb.$transaction(async (tx) => {
        await setTenantContext(tx, { orgId, userId: user.id });
        return fn(tx);
      });
    const conversation = (orgId: string, updatedAt: Date) =>
      asUser(orgId, async (tx) => {
        const c = await tx.aiConversation.create({
          data: {
            organizationId: orgId,
            userId: user.id,
            title: 'Chat',
            createdAt: updatedAt,
            updatedAt,
          },
        });
        await tx.aiConversationMessage.create({
          data: {
            organizationId: orgId,
            conversationId: c.id,
            userId: user.id,
            role: 'user',
            content: { text: 'secret question' },
            createdAt: updatedAt,
          },
        });
        await tx.aiPendingAction.create({
          data: {
            organizationId: orgId,
            conversationId: c.id,
            userId: user.id,
            tool: 'create_task',
            args: { title: 'x' },
            summary: 'create task',
            createdAt: updatedAt,
            expiresAt: new Date(updatedAt.getTime() + 900_000),
          },
        });
        return c.id;
      });
    const old = await conversation(org, ago(31 * DAY));
    const fresh = await conversation(org, ago(5 * DAY));
    const zeroIdle = await conversation(zero, ago(2 * 3_600_000));
    const zeroActive = await conversation(zero, ago(10 * 60_000));

    const r = await job().tick();
    expect(r.failed).toBe(0);
    expect(r.conversations).toBeGreaterThanOrEqual(2);
    const exists = (orgId: string, id: string) =>
      asUser(orgId, async (tx) => ({
        conversation: await tx.aiConversation.count({ where: { id } }),
        messages: await tx.aiConversationMessage.count({ where: { conversationId: id } }),
        actions: await tx.aiPendingAction.count({ where: { conversationId: id } }),
      }));
    expect(await exists(org, old)).toEqual({ conversation: 0, messages: 0, actions: 0 });
    expect(await exists(zero, zeroIdle)).toEqual({ conversation: 0, messages: 0, actions: 0 });
    expect(await exists(org, fresh)).toEqual({ conversation: 1, messages: 1, actions: 1 });
    expect(await exists(zero, zeroActive)).toEqual({ conversation: 1, messages: 1, actions: 1 });
    // the worker never reads the content of a conversation
    await expect(
      asTenant(h.workerDb, org, (tx) =>
        tx.aiConversationMessage.findMany({ select: { content: true } }),
      ),
    ).rejects.toThrow(/permission denied/);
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
