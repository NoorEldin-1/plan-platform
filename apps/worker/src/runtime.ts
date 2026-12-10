import { createDb, type PrismaClient } from '@plan/database';
import {
  createSmtpTransport,
  loadInvitationDeliveryConfig,
  loadSmtpConfig,
  type EmailTransport,
  type InvitationDeliveryConfig,
} from '@plan/notifications';
import type { Redis } from 'ioredis';
import { type WorkerConfig } from './config.js';
import { createInvitationEmailHandler, HandlerRegistry } from './handlers/index.js';
import { createLogger, describeError, type Logger } from './logger.js';
import { OutboxDispatcher } from './outbox/dispatcher.js';
import { createOutboxProcessor } from './outbox/processor.js';
import { createPrismaOutboxStore } from './outbox/store.js';
import { createOutboxConsumer, createOutboxQueue, createValkeyConnection } from './queue.js';

export interface ReadinessCheck {
  name: string;
  check(): Promise<void>;
}

export interface WorkerRuntime {
  readonly dispatcher: OutboxDispatcher;
  readonly registry: HandlerRegistry;
  readonly checks: ReadinessCheck[];
  /** Graceful stop: no new claims, in-flight jobs finish (bounded), connections closed. Idempotent. */
  stop(): Promise<void>;
}

export interface RuntimeDeps {
  logger?: Logger;
  /** The e-mail relay. Production uses SMTP only; test doubles are injected by tests, never created here. */
  transport: EmailTransport;
  invitationConfig: InvitationDeliveryConfig;
  /** Injected for tests; otherwise created from the config. */
  db?: PrismaClient;
  connection?: Redis;
  /** Disable the poll loop (tests drive `dispatcher.tick()` themselves). */
  autoStart?: boolean;
}

/** Production wiring: SMTP relay and invitation settings from the environment (fails fast when invalid). */
export function loadProductionDeps(
  env: Record<string, string | undefined> = process.env,
): RuntimeDeps {
  return {
    transport: createSmtpTransport(loadSmtpConfig(env)),
    invitationConfig: loadInvitationDeliveryConfig(env),
  };
}

const withTimeout = async <T>(promise: Promise<T>, ms: number, what: string): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** Builds and starts the outbox dispatcher + consumers. */
export async function startWorker(config: WorkerConfig, deps: RuntimeDeps): Promise<WorkerRuntime> {
  const logger = deps.logger ?? createLogger();
  const db =
    deps.db ??
    createDb({
      connectionString: config.databaseUrl,
      max: config.dbPoolSize,
      applicationName: 'plan-worker',
    });
  const ownsDb = !deps.db;
  const connection = deps.connection ?? createValkeyConnection({ valkeyUrl: config.valkeyUrl });
  const ownsConnection = !deps.connection;

  const registry = new HandlerRegistry().register(
    createInvitationEmailHandler({ db, transport: deps.transport, config: deps.invitationConfig }),
  );
  const store = createPrismaOutboxStore(db);
  const outboxQueue = createOutboxQueue({
    connection,
    name: config.queueName,
    prefix: config.queuePrefix,
  });
  const process = createOutboxProcessor({
    store,
    registry,
    logger,
    maxAttempts: config.maxAttempts,
    backoff: { baseMs: config.backoffBaseMs, maxMs: config.backoffMaxMs },
  });
  const consumer = createOutboxConsumer({
    connection,
    name: config.queueName,
    prefix: config.queuePrefix,
    concurrency: config.concurrency,
    process,
  });
  const dispatcher = new OutboxDispatcher({
    store,
    sink: outboxQueue,
    registry,
    logger,
    options: {
      batchSize: config.batchSize,
      leaseSeconds: config.leaseSeconds,
      maxAttempts: config.maxAttempts,
      pollIntervalMs: config.pollIntervalMs,
    },
  });

  try {
    await withTimeout(outboxQueue.queue.waitUntilReady(), 30_000, 'valkey connection');
  } catch (error) {
    // Valkey unreachable at boot: release what was opened so the process can exit and be restarted by its supervisor.
    await Promise.allSettled([consumer.close(true), outboxQueue.close()]);
    if (ownsConnection) connection.disconnect();
    if (ownsDb) await db.$disconnect().catch(() => undefined);
    throw error;
  }
  if (deps.autoStart !== false) dispatcher.start();
  logger.info('worker started', {
    eventTypes: registry.eventTypes(),
    concurrency: config.concurrency,
  });

  const checks: ReadinessCheck[] = [
    {
      name: 'database',
      check: async () => {
        await withTimeout(db.$queryRaw`SELECT 1`, 2000, 'database check');
      },
    },
    {
      name: 'valkey',
      check: async () => {
        const reply = await withTimeout(connection.ping(), 2000, 'valkey check');
        if (reply !== 'PONG') throw new Error('unexpected PING reply');
      },
    },
  ];

  let stopping: Promise<void> | undefined;
  return {
    dispatcher,
    registry,
    checks,
    stop() {
      stopping ??= (async () => {
        logger.info('worker stopping');
        const step = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
          try {
            await withTimeout(fn(), config.shutdownTimeoutMs, name);
          } catch (error) {
            logger.error('shutdown step failed', { step: name, error: describeError(error) });
          }
        };
        await step('dispatcher', () => dispatcher.stop());
        // Active jobs finish; if they do not within the timeout they are abandoned and re-delivered after their lease.
        try {
          await withTimeout(consumer.close(), config.shutdownTimeoutMs, 'consumer');
        } catch (error) {
          logger.warn('consumer did not drain in time, forcing', { error: describeError(error) });
          await step('consumer-force', () => consumer.close(true));
        }
        await step('queue', () => outboxQueue.close());
        await step('transport', async () => deps.transport.close?.());
        if (ownsConnection) await step('valkey', () => connection.quit());
        if (ownsDb) await step('database', () => db.$disconnect());
        logger.info('worker stopped');
      })();
      return stopping;
    },
  };
}
