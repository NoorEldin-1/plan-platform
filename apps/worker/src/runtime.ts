import { createDb, type PrismaClient } from '@plan/database';
import {
  createRealtimePublisher,
  createSmtpTransport,
  loadInvitationDeliveryConfig,
  createWebPushSender,
  loadSmtpConfig,
  loadWebPushConfig,
  type EmailTransport,
  type InvitationDeliveryConfig,
  type WebPushSender,
} from '@plan/notifications';
import {
  createClamavScanner,
  createObjectStore,
  loadScannerConfig,
  loadStorageConfig,
  loadUploadPolicy,
} from '@plan/storage';
import { getMetrics } from '@plan/observability';
import { MeilisearchAdapter, loadMeilisearchConfig, type SearchAdapter } from '@plan/search';
import type { Redis } from 'ioredis';
import { type WorkerConfig } from './config.js';
import {
  createFileScanHandler,
  createInvitationEmailHandler,
  createNotificationHandler,
  createApprovalRetractionHandler,
  createChatProjectListHandler,
  createChatProjectUpdatesHandler,
  createChatPushHandler,
  HandlerRegistry,
  type FileScanHandlerDeps,
} from './handlers/index.js';
import { createLogger, describeError, type Logger } from './logger.js';
import { oldestWaitingTimestamp, sampleMetrics } from './metrics-sampler.js';
import { ApprovalTimerJob } from './jobs/approval-timers.js';
import { DailySummaryJob } from './jobs/daily-summary.js';
import { AiRetentionJob } from './ai-retention/ai-retention.js';
import { ChatRetentionJob } from './chat-retention/chat-retention.js';
import { FileRetentionJob } from './file-retention/file-retention.js';
import { SupportAccessExpiryJob } from './support-access/support-access-expiry.js';
import { AutomationTimersJob } from './automation/index.js';
import { RecurringTasksJob } from './recurring-tasks/index.js';
import { createDbDeliveryLedger } from './delivery-ledger.js';
import { createWorkerFeatureFlags } from './feature-flags.js';
import { createSearchIndexHandler } from './search/index.js';
import { createAiIndexHandler } from './ai/index.js';
import { createExportJobHandler, ReportSchedulesJob } from './reports/index.js';
import {
  CompetitorTracker,
  InboxPuller,
  MetricsPuller,
  PublishingRunner,
  loadPublishingConfig,
  type PublishingConfig,
} from './publishing/index.js';
import { OutboxDispatcher } from './outbox/dispatcher.js';
import { createOutboxProcessor } from './outbox/processor.js';
import { createPrismaOutboxStore } from './outbox/store.js';
import { createOutboxConsumer, createOutboxQueue, createValkeyConnection } from './queue.js';

export interface ReadinessCheck {
  name: string;
  check(): Promise<void>;
  /**
   * Reported on `/ready` but never makes the worker unready. The virus scanner is one: while ClamAV is down, uploads
   * stay unscanned (unusable, never served as clean) and their scans are retried with backoff, while every other job
   * keeps running.
   */
  optional?: boolean;
}

export interface WorkerRuntime {
  readonly dispatcher: OutboxDispatcher;
  /** Fires due approval reminders and escalations. */
  readonly approvalTimers: ApprovalTimerJob;
  /** Sends each person their daily summary at the organization's summary hour, on its clock. */
  readonly dailySummary: DailySummaryJob;
  /** Runs due scheduled reports (re-checking every recipient's access). */
  readonly reportSchedules: ReportSchedulesJob;
  /** Purges expired AI prompts / outputs and closes abandoned AI reservations (task 4.3). */
  readonly aiRetention: AiRetentionJob;
  /** Deletes chat messages past the organization's limit. */
  readonly chatRetention: ChatRetentionJob;
  /** Removes deleted files, abandoned uploads and expired exports from the object store. */
  readonly fileRetention: FileRetentionJob;
  readonly supportAccessExpiry: SupportAccessExpiryJob;
  /** Records runs of automation workflows whose schedule / one-shot time is due (executed by the API runner). */
  readonly automationTimers: AutomationTimersJob;
  /** Materialises the tasks of recurring task templates. */
  readonly recurringTasks: RecurringTasksJob;
  /** Runs scheduled publishing jobs; absent when publishing is not configured (no token keys, outside production). */
  readonly publishing: PublishingRunner | undefined;
  /** Pulls provider metrics for published posts; present with publishing. */
  readonly metrics: MetricsPuller | undefined;
  /** Polls the community inbox of connected accounts; present with publishing. */
  readonly inbox: InboxPuller | undefined;
  /** Reads the public figures of followed competitors; present with publishing. */
  readonly competitors: CompetitorTracker | undefined;
  readonly registry: HandlerRegistry;
  readonly checks: ReadinessCheck[];
  /** Refreshes the pull-style gauges (queue age, stalled publishing jobs); called on each metrics scrape. */
  sampleMetrics(): Promise<void>;
  /** Graceful stop: no new claims, in-flight jobs finish (bounded), connections closed. Idempotent. */
  stop(): Promise<void>;
}

export interface RuntimeDeps {
  logger?: Logger;
  /** The e-mail relay. Production uses SMTP only; test doubles are injected by tests, never created here. */
  transport: EmailTransport;
  invitationConfig: InvitationDeliveryConfig;
  /** File scanning (object store + ClamAV). Absent: `file.scan_requested` events have no consumer and stay unscanned. */
  files?: Omit<FileScanHandlerDeps, 'db' | 'logger' | 'realtime'>;
  /** Social publishing (token keys + provider adapters). Absent: scheduled posts are not sent by this worker. */
  publishing?: PublishingConfig;
  /** Notifications of the browser itself (VAPID keys). Absent: nobody is told while Plane is closed. */
  push?: WebPushSender;
  /** Optional Meilisearch index writer (MEILISEARCH_URL). Absent: search events have no consumer. */
  search?: SearchAdapter;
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
  // Validated first: a bad relay is reported before any optional subsystem's configuration.
  const transport = createSmtpTransport(loadSmtpConfig(env));
  const invitationConfig = loadInvitationDeliveryConfig(env);
  const production = env.NODE_ENV === 'production';
  // Outside production the scanner is optional (no S3_ENDPOINT = no file handling); in production it is required.
  const files =
    production || env.S3_ENDPOINT?.trim()
      ? {
          store: createObjectStore(loadStorageConfig(env)),
          scanner: createClamavScanner(loadScannerConfig(env)),
          policy: loadUploadPolicy(env),
        }
      : undefined;
  const publishing = loadPublishingConfig(env);
  const push = loadWebPushConfig(env);
  const meili = loadMeilisearchConfig(env);
  return {
    ...(meili ? { search: new MeilisearchAdapter({ url: meili.url, apiKey: meili.apiKey }) } : {}),
    transport,
    invitationConfig,
    ...(push ? { push: createWebPushSender(push) } : {}),
    ...(files ? { files } : {}),
    ...(publishing ? { publishing } : {}),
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

  const realtime = createRealtimePublisher(connection);
  const registry = new HandlerRegistry({
    ledger: (organizationId) => createDbDeliveryLedger(db, organizationId),
  })
    .register(
      createInvitationEmailHandler({
        db,
        transport: deps.transport,
        config: deps.invitationConfig,
      }),
    )
    .register(
      createNotificationHandler({
        db,
        transport: deps.transport,
        appUrl: deps.invitationConfig.appUrl,
        unsubscribeKey: deps.invitationConfig.unsubscribeKey,
        realtime,
        logger,
      }),
    )
    .register(createApprovalRetractionHandler({ db, logger }))
    .register(createAiIndexHandler({ db, flags: createWorkerFeatureFlags(db) }))
    .register(
      createChatProjectUpdatesHandler({
        db,
        flags: createWorkerFeatureFlags(db),
        realtime,
        logger,
      }),
    )
    .register(
      createChatProjectListHandler({
        db,
        flags: createWorkerFeatureFlags(db),
        realtime,
        logger,
      }),
    )
    .register(createChatPushHandler({ db, sender: deps.push, logger }));
  if (deps.search)
    registry.register(
      createSearchIndexHandler({
        db,
        adapter: deps.search,
        flags: createWorkerFeatureFlags(db),
        logger,
      }),
    );
  if (deps.files) registry.register(createFileScanHandler({ db, logger, realtime, ...deps.files }));
  // Report exports are written to the same object store as attachments. Without one the request is still accepted by
  // the API (503) or, for events already queued, retried until the store is configured.
  if (deps.files)
    registry.register(createExportJobHandler({ db, store: deps.files.store, logger }));
  else
    logger.warn(
      'file scanning is not configured (no S3_ENDPOINT): the API refuses uploads in this setup',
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
  const approvalTimers = new ApprovalTimerJob({
    db,
    logger,
    options: {
      intervalMs: config.approvalTimersIntervalMs,
      batchSize: config.approvalTimersBatchSize,
    },
  });
  const dailySummary = new DailySummaryJob({
    db,
    logger,
    options: {
      intervalMs: config.dailySummaryIntervalMs,
      batchSize: config.dailySummaryBatchSize,
    },
  });
  const reportSchedules = new ReportSchedulesJob({
    db,
    store: deps.files?.store,
    logger,
    options: {
      intervalMs: config.reportSchedulesIntervalMs,
      batchSize: config.reportSchedulesBatchSize,
    },
  });
  const aiRetention = new AiRetentionJob({
    db,
    logger,
    options: {
      intervalMs: config.aiRetentionIntervalMs,
      batchSize: config.aiRetentionBatchSize,
      pendingSeconds: config.aiRetentionPendingSeconds,
    },
  });
  const chatRetention = new ChatRetentionJob({
    db,
    logger,
    store: deps.files?.store,
    options: {
      intervalMs: config.chatRetentionIntervalMs,
      batchSize: config.chatRetentionBatchSize,
      threads: config.chatRetentionThreads,
    },
  });
  const fileRetention = new FileRetentionJob({
    db,
    logger,
    store: deps.files?.store,
    options: {
      intervalMs: config.fileRetentionIntervalMs,
      batchSize: config.fileRetentionBatchSize,
      objects: config.fileRetentionObjects,
      purgeAfterDays: config.filePurgeAfterDays,
    },
  });
  const supportAccessExpiry = new SupportAccessExpiryJob({
    db,
    logger,
    options: {
      intervalMs: config.supportAccessExpiryIntervalMs,
      batchSize: config.supportAccessExpiryBatchSize,
    },
  });
  const automationTimers = new AutomationTimersJob({
    db,
    logger,
    flags: createWorkerFeatureFlags(db),
    options: {
      intervalMs: config.automationTimersIntervalMs,
      batchSize: config.automationTimersBatchSize,
    },
  });
  const recurringTasks = new RecurringTasksJob({
    db,
    logger,
    options: {
      intervalMs: config.recurringTasksIntervalMs,
      batchSize: config.recurringTasksBatchSize,
      maxPerTemplate: config.recurringTasksMaxPerTemplate,
      catchUpMs: config.recurringTasksCatchUpMs,
    },
  });
  const publishing = deps.publishing
    ? new PublishingRunner({
        db,
        logger,
        config: deps.publishing,
        ...(deps.files ? { objectStore: deps.files.store } : {}),
      })
    : undefined;
  const metrics = deps.publishing
    ? new MetricsPuller({ db, logger, config: deps.publishing })
    : undefined;
  const inbox = deps.publishing
    ? new InboxPuller({ db, logger, config: deps.publishing })
    : undefined;
  const competitors = deps.publishing
    ? new CompetitorTracker({ db, logger, config: deps.publishing })
    : undefined;
  if (!publishing) {
    logger.warn(
      'social publishing is not configured (no SOCIAL_TOKEN_ENCRYPTION_KEYS): scheduled posts are not sent',
    );
  }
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
  if (deps.autoStart !== false) {
    dispatcher.start();
    approvalTimers.start();
    dailySummary.start();
    reportSchedules.start();
    aiRetention.start();
    chatRetention.start();
    fileRetention.start();
    supportAccessExpiry.start();
    automationTimers.start();
    recurringTasks.start();
    publishing?.start();
    metrics?.start();
    inbox?.start();
    competitors?.start();
  }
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
  if (deps.files) {
    const { store: objectStore, scanner } = deps.files;
    checks.push(
      {
        name: 'object-store',
        check: () => withTimeout(objectStore.ping(), 3000, 'object store check'),
      },
      {
        name: 'virus-scanner',
        optional: true,
        check: () => withTimeout(scanner.ping(), 3000, 'virus scanner check'),
      },
    );
  }

  let stopping: Promise<void> | undefined;
  return {
    dispatcher,
    approvalTimers,
    dailySummary,
    reportSchedules,
    aiRetention,
    chatRetention,
    fileRetention,
    supportAccessExpiry,
    automationTimers,
    recurringTasks,
    publishing,
    metrics,
    inbox,
    competitors,
    registry,
    checks,
    sampleMetrics: () =>
      sampleMetrics({
        metrics: getMetrics(),
        logger,
        queueName: config.queueName,
        oldestWaiting: () => oldestWaitingTimestamp(outboxQueue.queue),
        countStalled: publishing ? () => publishing.countStalled() : undefined,
      }),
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
        await step('approval-timers', () => approvalTimers.stop());
        await step('daily-summary', () => dailySummary.stop());
        await step('report-schedules', () => reportSchedules.stop());
        await step('ai-retention', () => aiRetention.stop());
        await step('chat-retention', () => chatRetention.stop());
        await step('file-retention', () => fileRetention.stop());
        await step('support-access-expiry', () => supportAccessExpiry.stop());
        await step('automation-timers', () => automationTimers.stop());
        await step('recurring-tasks', () => recurringTasks.stop());
        if (publishing) await step('publishing', () => publishing.stop());
        if (metrics) await step('metrics', () => metrics.stop());
        if (inbox) await step('inbox', () => inbox.stop());
        if (competitors) await step('competitors', () => competitors.stop());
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
