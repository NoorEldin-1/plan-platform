import { randomUUID } from 'node:crypto';
import { createDb, createSystemDb, withTenant, type PrismaClient } from '@plan/database';
import {
  createSmtpTransport,
  loadInvitationDeliveryConfig,
  sealValue,
  type EmailMessage,
  type EmailTransport,
  type InvitationDeliveryConfig,
} from '@plan/notifications';
import { createFactories, type Factories } from '@plan/testing';
import { loadWorkerConfig, type WorkerConfig } from '../config.js';
import { silentLogger } from '../logger.js';
import { startWorker, type WorkerRuntime } from '../runtime.js';
import type { WorkerTestInfra } from './provided.js';

export interface MailpitMessage {
  ID: string;
  Subject: string;
  To: { Address: string }[];
}

export interface Harness {
  infra: WorkerTestInfra;
  /** plan_app: writes events the way the API does (and inspects tenant state). */
  appDb: PrismaClient;
  /** plan_worker: the role the worker itself runs as (the only one that may call plan_outbox_claim). */
  workerDb: PrismaClient;
  systemDb: PrismaClient;
  factories: Factories;
  invitationConfig: InvitationDeliveryConfig;
  /** Fast-retry config on an isolated queue prefix. */
  config(overrides?: Record<string, string>): WorkerConfig;
  smtp(): EmailTransport;
  newOrg(): Promise<string>;
  /** Writes an `invitation.created` outbox event the way the API does (plan_app, tenant context). */
  invitationEvent(
    orgId: string,
    options?: { eventType?: string; payload?: Record<string, unknown>; email?: string },
  ): Promise<{ id: string; email: string; token: string; invitationId: string }>;
  rawEvent(orgId: string, eventType: string, payload?: Record<string, unknown>): Promise<string>;
  eventRow(orgId: string, id: string): Promise<EventRow | null>;
  waitForEvent(
    orgId: string,
    id: string,
    predicate: (row: EventRow) => boolean,
    timeoutMs?: number,
  ): Promise<EventRow>;
  mailTo(email: string): Promise<MailpitMessage[]>;
  waitForMail(email: string, count?: number, timeoutMs?: number): Promise<MailpitMessage[]>;
  start(
    config: WorkerConfig,
    transport?: EmailTransport,
    autoStart?: boolean,
  ): Promise<WorkerRuntime>;
  /** Stops every runtime started so far (each test must leave no poller behind: they all share one database). */
  stopAll(): Promise<void>;
  close(): Promise<void>;
}

export interface EventRow {
  id: string;
  eventType: string;
  attempts: number;
  lastError: string | null;
  availableAt: Date;
  dispatchedAt: Date | null;
  deadLetteredAt: Date | null;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function createHarness(infra: WorkerTestInfra): Promise<Harness> {
  const appDb = createDb({
    connectionString: infra.appUrl,
    max: 8,
    applicationName: 'plan-worker-test',
  });
  const workerDb = createDb({
    connectionString: infra.workerUrl,
    max: 3,
    applicationName: 'plan-worker-test-claimant',
  });
  const systemDb = createSystemDb({ connectionString: infra.migratorUrl, max: 3 });
  const factories = createFactories(systemDb);
  const invitationConfig = loadInvitationDeliveryConfig({
    APP_URL: 'http://localhost:3000',
    SESSION_SECRET: 'worker-integration-test-secret-0123456789',
  });
  const runtimes: WorkerRuntime[] = [];
  const transports: EmailTransport[] = [];

  const smtp = (): EmailTransport => {
    const t = createSmtpTransport({
      host: infra.smtpHost,
      port: infra.smtpPort,
      secure: false,
      from: 'Plane <no-reply@plan.test>',
    });
    transports.push(t);
    return t;
  };

  const h: Harness = {
    infra,
    appDb,
    workerDb,
    systemDb,
    factories,
    invitationConfig,
    config(overrides = {}) {
      return loadWorkerConfig({
        WORKER_DATABASE_URL: infra.workerUrl,
        VALKEY_URL: infra.valkeyUrl,
        QUEUE_PREFIX: `t${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        OUTBOX_POLL_INTERVAL_MS: '50',
        JOB_BACKOFF_MS: '50',
        JOB_BACKOFF_MAX_MS: '200',
        JOB_MAX_ATTEMPTS: '4',
        OUTBOX_LEASE_SECONDS: '60',
        WORKER_CONCURRENCY: '4',
        WORKER_SHUTDOWN_TIMEOUT_MS: '5000',
        ...overrides,
      });
    },
    smtp,
    async newOrg() {
      return (await factories.org({ defaultRoles: false })).id;
    },
    async invitationEvent(orgId, options = {}) {
      const invitationId = randomUUID();
      const token = `tok_${randomUUID()}`;
      const email = options.email ?? `invitee-${randomUUID().slice(0, 8)}@invitees.test`;
      const payload = {
        invitationId,
        email,
        locale: 'en',
        organizationName: 'Acme',
        inviterName: 'Ola',
        roleName: 'Employee',
        expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        sealedToken: sealValue(invitationConfig.sealKey, token, invitationId),
        ...options.payload,
      };
      const id = await h.rawEvent(orgId, options.eventType ?? 'invitation.created', payload);
      return { id, email, token, invitationId };
    },
    async rawEvent(orgId, eventType, payload = {}) {
      const row = await withTenant(
        orgId,
        randomUUID(),
        async (tx) => {
          const created = await tx.outboxEvent.create({
            data: {
              organizationId: orgId,
              eventType,
              payload: payload as never,
              correlationId: `corr-${randomUUID().slice(0, 8)}`,
            },
          });
          // Prisma fills available_at from the CLIENT clock; the claim compares it with the DATABASE clock. Make the
          // event due by the database's own clock so a test never depends on the two clocks agreeing to the
          // millisecond (an event stamped "in the future" is invisible to the claim and the test sees an empty claim).
          await tx.$executeRaw`UPDATE outbox_events SET available_at = clock_timestamp() - interval '1 second' WHERE id = ${created.id}::uuid`;
          return created;
        },
        { db: appDb },
      );
      return row.id;
    },
    async eventRow(orgId, id) {
      return withTenant(
        orgId,
        randomUUID(),
        (tx) =>
          tx.outboxEvent.findUnique({
            where: { id },
            select: {
              id: true,
              eventType: true,
              attempts: true,
              lastError: true,
              availableAt: true,
              dispatchedAt: true,
              deadLetteredAt: true,
            },
          }),
        { db: appDb },
      );
    },
    async waitForEvent(orgId, id, predicate, timeoutMs = 30_000) {
      const deadline = Date.now() + timeoutMs;
      let last: EventRow | null = null;
      while (Date.now() < deadline) {
        last = await h.eventRow(orgId, id);
        if (last && predicate(last)) return last;
        await sleep(50);
      }
      throw new Error(
        `event ${id} did not reach the expected state in ${timeoutMs}ms; last: ${JSON.stringify(last)}`,
      );
    },
    async mailTo(email) {
      const res = await fetch(`${infra.mailpitApi}/api/v1/messages?limit=500`);
      const body = (await res.json()) as { messages: MailpitMessage[] };
      return body.messages.filter((m) =>
        m.To.some((t) => t.Address.toLowerCase() === email.toLowerCase()),
      );
    },
    async waitForMail(email, count = 1, timeoutMs = 30_000) {
      const deadline = Date.now() + timeoutMs;
      let found: MailpitMessage[] = [];
      while (Date.now() < deadline) {
        found = await h.mailTo(email);
        if (found.length >= count) return found;
        await sleep(100);
      }
      throw new Error(`expected ${count} mail(s) to ${email}, found ${found.length}`);
    },
    async start(config, transport = smtp(), autoStart = true) {
      const rt = await startWorker(config, {
        logger: silentLogger,
        transport,
        invitationConfig,
        autoStart,
      });
      runtimes.push(rt);
      return rt;
    },
    async stopAll() {
      await Promise.all(runtimes.splice(0).map((r) => r.stop()));
    },
    async close() {
      await h.stopAll();
      await Promise.allSettled(transports.map((t) => t.close?.()));
      await Promise.allSettled([
        appDb.$disconnect(),
        workerDb.$disconnect(),
        systemDb.$disconnect(),
      ]);
    },
  };
  return h;
}

/** Wraps a transport: fails the first `failures` sends, records every attempt. */
export function flakyTransport(
  inner: EmailTransport,
  failures: number,
): EmailTransport & { attempts: EmailMessage[] } {
  let left = failures;
  const attempts: EmailMessage[] = [];
  return {
    attempts,
    async send(message) {
      attempts.push(message);
      if (left > 0) {
        left -= 1;
        throw new Error('simulated relay outage');
      }
      return inner.send(message);
    },
    close: () => inner.close?.() ?? Promise.resolve(),
  };
}

/** A relay that is permanently down. */
export function downTransport(): EmailTransport & { attempts: EmailMessage[] } {
  const attempts: EmailMessage[] = [];
  return {
    attempts,
    async send(message) {
      attempts.push(message);
      throw new Error('relay unavailable');
    },
  };
}
