import { randomUUID } from 'node:crypto';
import { withSystem, type Tx } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { WorkerFeatureFlags } from '../feature-flags.js';
import type { OutboxRecord } from '../outbox/types.js';
import { createHarness, type Harness } from '../testing/harness.js';
import '../testing/provided.js';
import { createAiIndexHandler } from './index-queue.js';

// Task 4.4: the retrieval indexer marks changed sources for re-embedding, per tenant, under RLS, as plan_worker.

let h: Harness;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const on: WorkerFeatureFlags = {
  resolve: async () => ({}) as never,
  isEnabled: async () => true,
};

const event = (orgId: string, eventType: string, resourceId: string | null): OutboxRecord => ({
  id: randomUUID(),
  organizationId: orgId,
  eventType,
  resourceId,
  revision: 1,
  schemaVersion: 1,
  payload: {},
  correlationId: null,
  attempts: 1,
  createdAt: new Date(),
});

const queue = (orgId: string) =>
  withSystem((tx) => tx.aiIndexQueue.findMany({ orderBy: { sourceType: 'asc' } }), {
    db: h.systemDb,
    context: { orgId },
  });

describe('ai-index handler', () => {
  it('queues one row per source and only moves enqueued_at on later changes', async () => {
    const org = await h.newOrg();
    const handler = createAiIndexHandler({ db: h.workerDb, flags: on });
    const taskId = randomUUID();
    await handler.handle(event(org, 'task.created', taskId));
    const [first] = await queue(org);
    await handler.handle(event(org, 'task.updated', taskId.toUpperCase()));
    await handler.handle(event(org, 'knowledge.document.updated', randomUUID()));
    const rows = await queue(org);
    expect(rows.map((r) => r.sourceType)).toEqual(['knowledge_document', 'task']);
    const task = rows.find((r) => r.sourceType === 'task')!;
    expect(task.sourceId).toBe(taskId);
    expect(task.enqueuedAt.getTime()).toBeGreaterThanOrEqual(first!.enqueuedAt.getTime());
  });

  it('skips tenants with the ai feature off, and never writes into another tenant', async () => {
    const a = await h.newOrg();
    const b = await h.newOrg();
    const off = createAiIndexHandler({
      db: h.workerDb,
      flags: { resolve: on.resolve, isEnabled: async (o) => o !== a },
    });
    await off.handle(event(a, 'project.updated', randomUUID()));
    await off.handle(event(b, 'project.updated', randomUUID()));
    expect(await queue(a)).toHaveLength(0);
    expect(await queue(b)).toHaveLength(1);
  });

  it('rejects malformed events permanently', async () => {
    const org = await h.newOrg();
    const handler = createAiIndexHandler({ db: h.workerDb, flags: on });
    await expect(handler.handle(event(org, 'task.updated', null))).rejects.toThrow(
      /missing resource id/,
    );
    await expect(handler.handle(event(org, 'task.moved', randomUUID()))).rejects.toThrow(
      /unexpected/,
    );
  });

  it('the worker role cannot read tasks or embeddings, nor delete queue rows', async () => {
    const org = await h.newOrg();
    const asWorker = <T>(fn: (tx: Tx) => Promise<T>) =>
      h.workerDb.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.org_id', ${org}, true)`;
        return fn(tx);
      });
    await expect(asWorker((tx) => tx.$queryRaw`SELECT 1 FROM "embeddings"`)).rejects.toThrow();
    await expect(asWorker((tx) => tx.$queryRaw`SELECT 1 FROM "tasks"`)).rejects.toThrow();
    await expect(asWorker((tx) => tx.$executeRaw`DELETE FROM "ai_index_queue"`)).rejects.toThrow();
  });
});
