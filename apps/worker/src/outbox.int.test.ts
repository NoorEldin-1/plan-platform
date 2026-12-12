import { randomUUID } from 'node:crypto';
import { withTenant } from '@plan/database';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { createHarness, downTransport, flakyTransport, type Harness } from './testing/harness.js';
import './testing/provided.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterEach(async () => {
  await h.stopAll();
});
afterAll(async () => {
  await h?.close();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('event -> e-mail', () => {
  it('delivers an invitation e-mail once, with the accept link, and closes the event', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org);
    const rt = await h.start(h.config());
    const [mail] = await h.waitForMail(ev.email);
    expect(mail?.Subject).toMatch(/Acme/);
    const row = await h.waitForEvent(org, ev.id, (r) => r.dispatchedAt !== null);
    expect(row).toMatchObject({ deadLetteredAt: null, lastError: null, attempts: 1 });

    const body = (await (
      await fetch(`${h.infra.mailpitApi}/api/v1/message/${mail?.ID}`)
    ).json()) as { Text: string; HTML: string };
    expect(body.Text).toContain(`http://localhost:3000/invites/${ev.token}`);
    await rt.stop();
  });

  it('handles invitation.resent the same way', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org, { eventType: 'invitation.resent' });
    await h.start(h.config());
    await h.waitForMail(ev.email);
    await h.waitForEvent(org, ev.id, (r) => r.dispatchedAt !== null);
  });

  it('two concurrent dispatchers over several tenants: every invitation arrives exactly once', async () => {
    const orgs = [await h.newOrg(), await h.newOrg(), await h.newOrg()];
    const events = [];
    for (let i = 0; i < 24; i += 1)
      events.push({ org: orgs[i % 3]!, ...(await h.invitationEvent(orgs[i % 3]!)) });

    const config = h.config({ OUTBOX_BATCH_SIZE: '5' }); // same prefix: both consume ONE queue
    const [a, b] = await Promise.all([h.start(config), h.start(config)]);
    await Promise.all(
      events.map((e) => h.waitForEvent(e.org, e.id, (r) => r.dispatchedAt !== null, 60_000)),
    );
    await sleep(1000); // late duplicates would show up now
    for (const e of events) expect(await h.mailTo(e.email), e.email).toHaveLength(1);
    const rows = await Promise.all(events.map((e) => h.eventRow(e.org, e.id)));
    expect(rows.every((r) => r?.attempts === 1)).toBe(true); // nobody was delivered twice by the outbox either
    await Promise.all([a.stop(), b.stop()]);
  });

  it('the same event handled twice in parallel (queue redelivery) still sends one e-mail', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org);
    const config = h.config();
    const [a, b] = await Promise.all([
      h.start(config, undefined, false),
      h.start(config, undefined, false),
    ]);
    // Hand the SAME event to the queue twice, as an at-least-once system may.
    const claimed = await h.workerDb.$queryRaw<
      { id: string }[]
    >`SELECT id FROM plan_outbox_claim(500, 60, 4) WHERE id = ${ev.id}::uuid`;
    expect(claimed).toHaveLength(1);
    const job = {
      eventId: ev.id,
      organizationId: org,
      eventType: 'invitation.created',
      attempt: 1,
    };
    const { Queue } = await import('bullmq');
    const { Redis } = await import('ioredis');
    const conn = new Redis(h.infra.valkeyUrl, { maxRetriesPerRequest: null });
    const q = new Queue(config.queueName, { connection: conn, prefix: config.queuePrefix });
    await Promise.all([
      q.add('invitation.created', job, { jobId: `${ev.id}_a` }),
      q.add('invitation.created', job, { jobId: `${ev.id}_b` }),
    ]);
    await h.waitForMail(ev.email);
    await h.waitForEvent(org, ev.id, (r) => r.dispatchedAt !== null);
    await sleep(1500);
    expect(await h.mailTo(ev.email)).toHaveLength(1);
    await q.close();
    conn.disconnect();
    await Promise.all([a.stop(), b.stop()]);
  });

  it('an event re-opened after delivery (outbox replay) does not send again', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org);
    const rt = await h.start(h.config());
    await h.waitForMail(ev.email);
    await h.waitForEvent(org, ev.id, (r) => r.dispatchedAt !== null);
    await withTenant(
      org,
      randomUUID(),
      (tx) =>
        tx.outboxEvent.update({
          where: { id: ev.id },
          data: { dispatchedAt: null, availableAt: new Date() },
        }),
      { db: h.appDb },
    );
    const row = await h.waitForEvent(org, ev.id, (r) => r.dispatchedAt !== null && r.attempts >= 2);
    expect(row.deadLetteredAt).toBeNull();
    await sleep(500);
    expect(await h.mailTo(ev.email)).toHaveLength(1);
    await rt.stop();
  });

  it('records the delivery in the tenant that owns the event, invisible to other tenants', async () => {
    const orgA = await h.newOrg();
    const orgB = await h.newOrg();
    const ev = await h.invitationEvent(orgA);
    await h.start(h.config());
    await h.waitForEvent(orgA, ev.id, (r) => r.dispatchedAt !== null);
    const key = `email:invitation:${ev.id}`;
    const inA = await withTenant(
      orgA,
      randomUUID(),
      (tx) => tx.idempotencyKey.findMany({ where: { key } }),
      { db: h.appDb },
    );
    const inB = await withTenant(
      orgB,
      randomUUID(),
      (tx) => tx.idempotencyKey.findMany({ where: { key } }),
      { db: h.appDb },
    );
    expect(inA).toHaveLength(1);
    expect(inA[0]?.response).toEqual({ state: 'sent' });
    expect(inB).toEqual([]);
  });
});

describe('failures', () => {
  it('a relay outage is retried with backoff and the e-mail still arrives once', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org);
    const transport = flakyTransport(h.smtp(), 2);
    await h.start(h.config(), transport);
    const row = await h.waitForEvent(org, ev.id, (r) => r.dispatchedAt !== null);
    expect(row.attempts).toBe(3);
    expect(transport.attempts).toHaveLength(3);
    await sleep(500);
    expect(await h.mailTo(ev.email)).toHaveLength(1);
  });

  it('keeps failing: retried up to the budget, then dead-lettered with the error recorded, nothing sent', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org);
    const transport = downTransport();
    await h.start(h.config({ JOB_MAX_ATTEMPTS: '3' }), transport);
    const row = await h.waitForEvent(org, ev.id, (r) => r.deadLetteredAt !== null);
    expect(row).toMatchObject({ attempts: 3, dispatchedAt: null });
    expect(row.lastError).toMatch(/relay unavailable/);
    expect(transport.attempts).toHaveLength(3);
    await sleep(600); // a dead letter is not retried any more
    expect((await h.eventRow(org, ev.id))?.attempts).toBe(3);
    expect(transport.attempts).toHaveLength(3);
    expect(await h.mailTo(ev.email)).toHaveLength(0);
  });

  it('retries wait for the backoff instead of hammering the relay', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org);
    const transport = downTransport();
    await h.start(
      h.config({ JOB_BACKOFF_MS: '400', JOB_BACKOFF_MAX_MS: '400', JOB_MAX_ATTEMPTS: '3' }),
      transport,
    );
    await h.waitForEvent(org, ev.id, (r) => r.attempts >= 1 && r.lastError !== null);
    const firstAt = Date.now();
    await h.waitForEvent(org, ev.id, (r) => r.deadLetteredAt !== null);
    // two retries, each waiting at least half of the 400ms step (equal jitter)
    expect(Date.now() - firstAt).toBeGreaterThanOrEqual(350);
  });

  it('a payload that can never succeed is dead-lettered at once, without retries', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org, { payload: { email: 'not-an-email' } });
    const transport = flakyTransport(h.smtp(), 0);
    await h.start(h.config(), transport);
    const row = await h.waitForEvent(org, ev.id, (r) => r.deadLetteredAt !== null);
    expect(row.attempts).toBe(1);
    expect(row.lastError).toMatch(/Invalid invitation event payload/);
    expect(transport.attempts).toHaveLength(0);
  });

  it('a sealed token that does not open (wrong key) is permanent too, and the token is never logged in last_error', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org, { payload: { sealedToken: 'v1.AAAA.BBBB.CCCC' } });
    await h.start(h.config());
    const row = await h.waitForEvent(org, ev.id, (r) => r.deadLetteredAt !== null);
    expect(row.attempts).toBe(1);
    expect(row.lastError).not.toContain('AAAA');
  });

  it('events with no consumer are closed, not retried and not mailed', async () => {
    const org = await h.newOrg();
    const id = await h.rawEvent(org, 'invitation.revoked', { invitationId: randomUUID() });
    await h.start(h.config());
    const row = await h.waitForEvent(org, id, (r) => r.dispatchedAt !== null);
    expect(row.deadLetteredAt).toBeNull();
  });
});

describe('restart and crash recovery', () => {
  it('events that piled up while no worker was running are delivered when it starts', async () => {
    const org = await h.newOrg();
    const events = [
      await h.invitationEvent(org),
      await h.invitationEvent(org),
      await h.invitationEvent(org),
    ];
    await sleep(300); // nobody is polling: they stay pending
    for (const e of events) expect((await h.eventRow(org, e.id))?.dispatchedAt).toBeNull();
    const rt = await h.start(h.config());
    for (const e of events) {
      await h.waitForMail(e.email);
      await h.waitForEvent(org, e.id, (r) => r.dispatchedAt !== null);
    }
    await rt.stop();
  });

  it('a worker restarted mid-stream neither loses nor duplicates events', async () => {
    const org = await h.newOrg();
    const first = await h.invitationEvent(org);
    const config = h.config();
    const a = await h.start(config);
    await h.waitForEvent(org, first.id, (r) => r.dispatchedAt !== null);
    await a.stop(); // graceful shutdown
    const second = await h.invitationEvent(org); // arrives while the worker is down
    await sleep(200);
    expect((await h.eventRow(org, second.id))?.dispatchedAt).toBeNull();
    const b = await h.start(config);
    await h.waitForMail(second.email);
    await h.waitForEvent(org, second.id, (r) => r.dispatchedAt !== null);
    expect(await h.mailTo(first.email)).toHaveLength(1);
    expect(await h.mailTo(second.email)).toHaveLength(1);
    await b.stop();
  });

  it('an event claimed by a worker that then crashed is re-delivered after its lease, once', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org);
    // "Crashed worker": it claimed the event (lease 1s) and vanished before doing anything.
    const claimed = await h.workerDb.$queryRaw<
      { id: string }[]
    >`SELECT id FROM plan_outbox_claim(500, 1, 4) WHERE id = ${ev.id}::uuid`;
    expect(claimed).toHaveLength(1);
    expect((await h.eventRow(org, ev.id))?.dispatchedAt).toBeNull();
    await h.start(h.config());
    const row = await h.waitForEvent(org, ev.id, (r) => r.dispatchedAt !== null, 30_000);
    expect(row.attempts).toBe(2);
    await sleep(500);
    expect(await h.mailTo(ev.email)).toHaveLength(1);
  });

  it('an event that crashes workers forever is dead-lettered when its attempts run out', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org);
    for (let i = 0; i < 4; i += 1) {
      await withTenant(
        org,
        randomUUID(),
        (tx) =>
          tx.outboxEvent.update({
            where: { id: ev.id },
            data: { availableAt: new Date(Date.now() - 1000) },
          }),
        { db: h.appDb },
      );
      await h.workerDb.$queryRaw`SELECT id FROM plan_outbox_claim(500, 1, 4)`; // claim, then "crash"
    }
    await withTenant(
      org,
      randomUUID(),
      (tx) =>
        tx.outboxEvent.update({
          where: { id: ev.id },
          data: { availableAt: new Date(Date.now() - 1000) },
        }),
      { db: h.appDb },
    );
    await h.start(h.config());
    const row = await h.waitForEvent(org, ev.id, (r) => r.deadLetteredAt !== null);
    expect(row.lastError).toMatch(/lease expired/);
    expect(await h.mailTo(ev.email)).toHaveLength(0);
  });
});

describe('readiness and shutdown', () => {
  it('readiness reflects the database and Valkey', async () => {
    const rt = await h.start(h.config());
    for (const c of rt.checks) await expect(c.check()).resolves.toBeUndefined();
    expect(rt.checks.map((c) => c.name)).toEqual(['database', 'valkey']);
    await rt.stop();
  });

  it('fails the valkey check when Valkey is unreachable and the database check when Postgres is', async () => {
    const { Redis } = await import('ioredis');
    const { createDb } = await import('@plan/database');
    const { startWorker } = await import('./runtime.js');
    const { silentLogger } = await import('./logger.js');
    const config = h.config();
    const connection = new Redis(h.infra.valkeyUrl, { maxRetriesPerRequest: null });
    const deadDb = createDb({
      connectionString: 'postgresql://plan_app:nope@127.0.0.1:1/none',
      max: 1,
    });
    const rt = await startWorker(config, {
      logger: silentLogger,
      transport: h.smtp(),
      invitationConfig: h.invitationConfig,
      connection,
      db: deadDb,
      autoStart: false,
    });
    const byName = Object.fromEntries(rt.checks.map((c) => [c.name, c]));
    await expect(byName.valkey!.check()).resolves.toBeUndefined();
    await expect(byName.database!.check()).rejects.toThrow();
    connection.disconnect();
    await expect(byName.valkey!.check()).rejects.toThrow();
    await rt.stop().catch(() => undefined);
    await deadDb.$disconnect().catch(() => undefined);
  });

  it('stop() is idempotent, stops claiming new events, and lets the in-flight work finish', async () => {
    const org = await h.newOrg();
    const rt = await h.start(h.config());
    await Promise.all([rt.stop(), rt.stop()]);
    await rt.stop();
    const ev = await h.invitationEvent(org);
    await sleep(400);
    const row = await h.eventRow(org, ev.id);
    expect(row).toMatchObject({ attempts: 0, dispatchedAt: null });
  });

  it('in-flight delivery completes during a graceful stop', async () => {
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org);
    const slow = flakyTransport(h.smtp(), 0);
    const send = slow.send.bind(slow);
    // "Claimed" (attempts >= 1) only means the dispatcher took the row; the job may still be queued. The stop must
    // happen while the e-mail send is genuinely IN FLIGHT, so wait for the send itself to begin.
    let sendStarted!: () => void;
    const inFlight = new Promise<void>((resolve) => (sendStarted = resolve));
    slow.send = async (m) => {
      sendStarted();
      await sleep(600);
      return send(m);
    };
    const rt = await h.start(h.config(), slow);
    await inFlight;
    await rt.stop();
    expect((await h.eventRow(org, ev.id))?.dispatchedAt).not.toBeNull();
    expect(await h.mailTo(ev.email)).toHaveLength(1);
  });
});
