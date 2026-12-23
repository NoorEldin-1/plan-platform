import { randomUUID } from 'node:crypto';
import { withTenant } from '@plan/database';
import {
  loadInvitationDeliveryConfig,
  type EmailMessage,
  type EmailTransport,
} from '@plan/notifications';
import type { SearchAdapter, SearchDocument } from '@plan/search';
import { createObjectStore, loadUploadPolicy } from '@plan/storage';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AutomationExecutor } from '../../apps/api/src/modules/automation/index.js';
import { loadWorkerConfig } from '../../apps/worker/src/config.js';
import { silentLogger } from '../../apps/worker/src/logger.js';
import { createOutboxProcessor } from '../../apps/worker/src/outbox/processor.js';
import { createPrismaOutboxStore } from '../../apps/worker/src/outbox/store.js';
import { loadPublishingConfig } from '../../apps/worker/src/publishing/index.js';
import { startWorker, type WorkerRuntime } from '../../apps/worker/src/runtime.js';
import { tables } from './inventory/schema.js';
import { OUTBOX_EVENTS, WORKER_JOBS } from './ledger/jobs.js';
import { fixtureIds, seedOrgA } from './support/seed.js';
import { changedTables, crossTenantReferences, tenantDigest } from './support/sweep.js';
import { bootWorld, suQuery, type World } from './support/world.js';

/**
 * Spec p.13 ("background jobs") and p.17 ("worker jobs cannot access the other organization's resources"): every
 * job type the real worker consumes is replayed with a foreign organization, and every periodic job runs with both
 * tenants present. The worker runs exactly as in production (plan_worker role, BullMQ on Valkey), with a capturing
 * mail relay and an always-clean virus scanner.
 */
let w: World;
let runtime: WorkerRuntime;
let connection: Redis;
let A: string;
let B: string;
let fixtures = new Map<string, string>();
const mail: EmailMessage[] = [];

const transport: EmailTransport = {
  async send(m) {
    mail.push(m);
    return { messageId: randomUUID() };
  },
};

beforeAll(async () => {
  w = await bootWorld();
  await seedOrgA(w);
  A = w.fx.orgA.id;
  B = w.fx.orgB.id;
  const tenant = tables()
    .filter((t) => t.tenant && t.hasId)
    .map((t) => t.table);
  fixtures = await fixtureIds(w, A, tenant);
  connection = new Redis(w.infra.valkeyUrl, { maxRetriesPerRequest: null });
  const publishing = loadPublishingConfig(process.env);
  runtime = await startWorker(
    loadWorkerConfig({
      WORKER_DATABASE_URL: w.infra.workerUrl,
      VALKEY_URL: w.infra.valkeyUrl,
      QUEUE_PREFIX: `sec${randomUUID().replace(/-/g, '').slice(0, 10)}`,
    }),
    {
      db: w.workerDb,
      connection,
      autoStart: false,
      logger: silentLogger,
      transport,
      invitationConfig: loadInvitationDeliveryConfig({
        APP_URL: 'http://plan.security.test',
        SESSION_SECRET: 'security-worker-session-secret-0123456789',
        INVITATION_SEAL_KEY: process.env.INVITATION_SEAL_KEY,
      }),
      files: {
        store: createObjectStore(w.infra.storage),
        scanner: { scan: async () => ({ status: 'clean' as const }), ping: async () => undefined },
        policy: loadUploadPolicy({}),
      },
      ...(publishing ? { publishing } : {}),
      search: recordingSearch,
    },
  );
});

afterAll(async () => {
  await runtime?.stop();
  connection?.disconnect();
  await w?.close();
});

const id = (t: string): string => {
  const v = fixtures.get(t);
  if (!v) throw new Error(`no Org A ${t} row`);
  return v;
};
const ownerA = () => w.fx.orgA.users.owner;

/** Search index writer (Meilisearch in production) that records which tenant and which documents it was handed. */
const searchCalls: { op: string; org: string; ids: string[] }[] = [];
const rec =
  (op: string) =>
  async (org: string, items: readonly (SearchDocument | string)[] = []): Promise<void> => {
    searchCalls.push({ op, org, ids: items.map((d) => (typeof d === 'string' ? d : d.id)) });
  };
const recordingSearch: SearchAdapter = {
  name: 'meilisearch',
  isReady: async () => true,
  markReady: async (org) => void searchCalls.push({ op: 'markReady', org, ids: [] }),
  markNotReady: async (org) => void searchCalls.push({ op: 'markNotReady', org, ids: [] }),
  ensureIndex: async (org) => {
    searchCalls.push({ op: 'ensureIndex', org, ids: [] });
    return { created: false };
  },
  index: rec('index'),
  delete: rec('delete'),
  reconcile: rec('reconcile'),
  query: async () => [],
};

async function outboxEvent(
  orgId: string,
  eventType: string,
  payload: unknown,
  resourceId?: string,
): Promise<string> {
  const actor = orgId === A ? w.fx.orgA.users.owner.id : w.fx.orgB.users.owner.id;
  const row = await withTenant(
    orgId,
    actor,
    (tx) =>
      tx.outboxEvent.create({
        data: {
          organizationId: orgId,
          eventType,
          payload: payload as object,
          correlationId: 'sec-probe',
          ...(resourceId ? { resourceId } : {}),
        },
      }),
    { db: w.appDb },
  );
  return row.id;
}

const processor = () =>
  createOutboxProcessor({
    store: createPrismaOutboxStore(w.workerDb),
    registry: runtime.registry,
    logger: silentLogger,
    maxAttempts: 5,
    backoff: { baseMs: 1000, maxMs: 1000 },
  });

describe('inventory', () => {
  it('the worker consumes exactly the ledger event types', () => {
    expect(runtime.registry.eventTypes()).toEqual(Object.keys(OUTBOX_EVENTS).sort());
  });

  it('the runtime exposes every ledger periodic job', () => {
    for (const k of Object.keys(WORKER_JOBS))
      expect(runtime[k as keyof WorkerRuntime], k).toBeDefined();
  });
});

describe.each(Object.entries(OUTBOX_EVENTS))('outbox job %s', (eventType, spec) => {
  const foreign = () => ({ id, userA: { id: ownerA().id, email: ownerA().email } });

  it("Org A's event id replayed under Org B's organization is skipped and left untouched", async () => {
    const eventId = await outboxEvent(A, eventType, spec.foreignPayload(foreign()));
    const before = await suQuery(w, `SELECT * FROM outbox_events WHERE id = $1`, [eventId]);
    const outcome = await processor()({ eventId, organizationId: B, eventType, attempt: 1 });
    expect(outcome).toBe('skipped');
    expect(await suQuery(w, `SELECT * FROM outbox_events WHERE id = $1`, [eventId])).toEqual(
      before,
    );
    // settle it so later ticks do not pick it up
    await suQuery(w, `UPDATE outbox_events SET dispatched_at = now() WHERE id = $1`, [eventId]);
  });

  it("Org B's own event naming Org A's ids changes nothing of Org A and reaches nobody of Org A", async () => {
    const before = await tenantDigest(w, A);
    const sent = mail.length;
    const eventId = await outboxEvent(
      B,
      eventType,
      spec.foreignPayload(foreign()),
      spec.resourceTable ? id(spec.resourceTable) : undefined,
    );
    await processor()({ eventId, organizationId: B, eventType, attempt: 1 }).catch(() => 'failed');
    expect(changedTables(before, await tenantDigest(w, A))).toEqual([]);
    const toA = mail.slice(sent).filter((m) => JSON.stringify(m.to).includes(ownerA().email));
    expect(toA, 'mail delivered to an Org A address from an Org B event').toEqual([]);
    const stored = await suQuery(
      w,
      `SELECT id FROM notifications WHERE organization_id = $1 AND recipient_user_id = $2`,
      [B, ownerA().id],
    );
    expect(stored).toEqual([]);
    // The probe itself planted an Org B event pointing at an Org A row: remove it so the cross-tenant sweeps of
    // this and the other suites only ever see references the product wrote.
    if (spec.resourceTable) await suQuery(w, `DELETE FROM outbox_events WHERE id = $1`, [eventId]);
  });
});

describe('search index (fed by the replays above)', () => {
  it('was only ever addressed for Org B, and was never handed an Org A document', async () => {
    expect(searchCalls.length, 'the search handler never ran').toBeGreaterThan(0);
    expect(searchCalls.filter((c) => c.org !== B)).toEqual([]);
    const aDocs = new Set(
      (
        await suQuery<{ id: string }>(
          w,
          `SELECT id::text AS id FROM knowledge_documents WHERE organization_id = $1`,
          [A],
        )
      ).map((r) => r.id),
    );
    // A delete of a missing id from Org B's own index is harmless; an index/reconcile with A's doc is a leak.
    expect(searchCalls.filter((c) => c.op !== 'delete' && c.ids.some((i) => aDocs.has(i)))).toEqual(
      [],
    );
  });
});

describe('per-tenant entry points replayed with a foreign organization', () => {
  it("publishing: runJob / reconcileJob / recoverStuck refuse Org A's job from Org B", async () => {
    expect(runtime.publishing, 'publishing must be configured in this suite').toBeDefined();
    const before = await tenantDigest(w, A);
    const job = id('publishing_jobs');
    expect(await runtime.publishing!.runJob(B, job)).toBe(false);
    expect(await runtime.publishing!.reconcileJob(B, job)).toBe(false);
    expect(await runtime.publishing!.recoverStuck(B, job)).toBe(false);
    expect(changedTables(before, await tenantDigest(w, A))).toEqual([]);
  });

  it("metrics: pullAccount refuses Org A's account from Org B", async () => {
    const before = await tenantDigest(w, A);
    const r = await runtime.metrics!.pullAccount(B, id('social_accounts'));
    expect(r.stored).toBe(0);
    expect(r.status).not.toBe('ok');
    expect(changedTables(before, await tenantDigest(w, A))).toEqual([]);
  });

  it("inbox: pullAccount refuses Org A's account from Org B", async () => {
    expect(runtime.inbox, 'the inbox puller must be configured in this suite').toBeDefined();
    const before = await tenantDigest(w, A);
    const r = await runtime.inbox!.pullAccount(B, id('social_accounts'));
    expect(r.stored).toBe(0);
    expect(r.status).not.toBe('ok');
    expect(changedTables(before, await tenantDigest(w, A))).toEqual([]);
  });

  it("competitors: checkOne refuses Org A's competitor from Org B", async () => {
    expect(
      runtime.competitors,
      'the competitor tracker must be configured in this suite',
    ).toBeDefined();
    const before = await tenantDigest(w, A);
    await runtime.competitors!.checkOne(B, id('competitor_profiles'));
    expect(changedTables(before, await tenantDigest(w, A))).toEqual([]);
  });

  it("automation: the executor does not claim Org A's run from Org B", async () => {
    const runId = randomUUID();
    await w.inOrg(A, async (tx) => {
      const run = await tx.workflowRun.findFirstOrThrow({ where: { organizationId: A } });
      await tx.workflowRun.create({
        data: {
          id: runId,
          organizationId: A,
          workflowId: run.workflowId,
          workflowVersionId: run.workflowVersionId,
          runAsMembershipId: run.runAsMembershipId,
          status: 'queued',
          triggerType: 'event',
          triggerKey: `sec-${runId}`,
        },
      });
    });
    const before = await tenantDigest(w, A);
    const executor = w.api.app.get(AutomationExecutor);
    expect(await executor.execute(B, runId)).toBe('not_claimed');
    expect(changedTables(before, await tenantDigest(w, A))).toEqual([]);
  });
});

describe('periodic jobs with both tenants present', () => {
  it('each tick leaves Org B untouched and writes no cross-tenant reference', async () => {
    const before = await tenantDigest(w, B);
    await runtime.dispatcher.tick();
    await runtime.approvalTimers.tick();
    await runtime.reportSchedules.tick();
    await runtime.aiRetention.tick();
    await runtime.chatRetention.tick();
    await runtime.automationTimers.tick();
    await runtime.publishing?.tick();
    await runtime.metrics?.tick();
    await runtime.inbox?.tick();
    await runtime.competitors?.tick();
    await runtime.dailySummary.tick();
    await runtime.recurringTasks.tick();
    await runtime.supportAccessExpiry.tick();
    // let the consumer drain what the dispatcher enqueued
    await new Promise((r) => setTimeout(r, 3000));
    const changed = changedTables(before, await tenantDigest(w, B)).filter(
      // the B events of the replay above are settled by the dispatcher: delivery state only; the daily summary job
      // records Org B's OWN run for the day (its bookkeeping row), never a reference to Org A (checked below)
      (t) => t !== 'outbox_events' && t !== 'daily_summary_runs',
    );
    expect(changed).toEqual([]);
    expect(await crossTenantReferences(w)).toEqual([]);
  });
});
