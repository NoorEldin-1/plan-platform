export class WorkerConfigError extends Error {
  override readonly name = 'WorkerConfigError';
}

export interface WorkerConfig {
  production: boolean;
  /** Worker role (plan_worker): the only role that may call plan_outbox_claim. Never the API's role or the migration role. */
  databaseUrl: string;
  valkeyUrl: string;
  queueName: string;
  queuePrefix: string;
  /** BullMQ consumer concurrency. */
  concurrency: number;
  /** Delivery attempts per outbox event before it is dead-lettered. */
  maxAttempts: number;
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** Pause between polls when the outbox is drained. */
  pollIntervalMs: number;
  /** Events claimed per poll. */
  batchSize: number;
  /** A claimed event that yields no result becomes due again after this long (crash recovery). */
  leaseSeconds: number;
  healthPort: number;
  /** Upper bound for a graceful shutdown before in-flight jobs are abandoned (they are re-delivered later). */
  shutdownTimeoutMs: number;
  dbPoolSize: number;
  /** Pause between scans for due approval reminders / escalations. */
  approvalTimersIntervalMs: number;
  /** Requests examined per scan. */
  approvalTimersBatchSize: number;
  /** Daily summary: pause between scans, and organizations examined per scan. */
  dailySummaryIntervalMs: number;
  dailySummaryBatchSize: number;
  /** Pause between scans for due report schedules, and schedules examined per scan. */
  reportSchedulesIntervalMs: number;
  reportSchedulesBatchSize: number;
  /** AI retention (task 4.3): pause between scans, tenants per scan, age after which a reservation is abandoned. */
  aiRetentionIntervalMs: number;
  aiRetentionBatchSize: number;
  aiRetentionPendingSeconds: number;
  /** Chat retention: pause between scans, tenants per scan, threads deleted per transaction. */
  chatRetentionIntervalMs: number;
  chatRetentionBatchSize: number;
  chatRetentionThreads: number;
  /** Purge of deleted files, abandoned uploads and expired exports: pause, tenants per scan, objects per transaction. */
  fileRetentionIntervalMs: number;
  fileRetentionBatchSize: number;
  fileRetentionObjects: number;
  /** Days between deleting a file and removing it from the object store for good. */
  filePurgeAfterDays: number;
  supportAccessExpiryIntervalMs: number;
  supportAccessExpiryBatchSize: number;
  /** Pause between scans for due automation timers (schedule / one-shot workflows), and workflows per scan. */
  automationTimersIntervalMs: number;
  automationTimersBatchSize: number;
  /** Recurring tasks: pause between scans, templates per scan, occurrences per template per scan, catch-up window. */
  recurringTasksIntervalMs: number;
  recurringTasksBatchSize: number;
  recurringTasksMaxPerTemplate: number;
  recurringTasksCatchUpMs: number;
}

type Env = Record<string, string | undefined>;

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new WorkerConfigError(`${name} must be an integer between ${min} and ${max}`);
  }
  return n;
}

function required(env: Env, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new WorkerConfigError(`${name} is required`);
  return v;
}

/**
 * Worker settings from the environment (spec p.18 "Persistence and queue"). Unknown or out-of-range values
 * fail at startup rather than at the first job.
 */
export function loadWorkerConfig(env: Env = process.env): WorkerConfig {
  const databaseUrl = required(env, 'WORKER_DATABASE_URL');
  const valkeyUrl = required(env, 'VALKEY_URL');
  try {
    const url = new URL(valkeyUrl);
    if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') throw new Error('protocol');
  } catch {
    throw new WorkerConfigError('VALKEY_URL must be a redis:// or rediss:// URL');
  }
  const backoffBaseMs = int(env, 'JOB_BACKOFF_MS', 2000, 1, 3_600_000);
  const backoffMaxMs = int(env, 'JOB_BACKOFF_MAX_MS', 15 * 60_000, backoffBaseMs, 86_400_000);
  const queuePrefix = env.QUEUE_PREFIX?.trim() || 'plan';
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(queuePrefix))
    throw new WorkerConfigError('QUEUE_PREFIX must be 1-40 letters, digits, - or _');
  return {
    production: env.NODE_ENV === 'production',
    databaseUrl,
    valkeyUrl,
    queueName: 'plan-outbox',
    queuePrefix,
    concurrency: int(env, 'WORKER_CONCURRENCY', 5, 1, 200),
    maxAttempts: int(env, 'JOB_MAX_ATTEMPTS', 5, 1, 100),
    backoffBaseMs,
    backoffMaxMs,
    pollIntervalMs: int(env, 'OUTBOX_POLL_INTERVAL_MS', 1000, 50, 600_000),
    batchSize: int(env, 'OUTBOX_BATCH_SIZE', 50, 1, 500),
    leaseSeconds: int(env, 'OUTBOX_LEASE_SECONDS', 120, 1, 86_400),
    healthPort: int(env, 'WORKER_HEALTH_PORT', int(env, 'WORKER_PORT', 4100, 0, 65535), 0, 65535),
    shutdownTimeoutMs: int(env, 'WORKER_SHUTDOWN_TIMEOUT_MS', 30_000, 100, 600_000),
    dbPoolSize: int(env, 'WORKER_DB_POOL_SIZE', 10, 1, 100),
    approvalTimersIntervalMs: int(env, 'APPROVAL_TIMERS_INTERVAL_MS', 60_000, 1000, 3_600_000),
    approvalTimersBatchSize: int(env, 'APPROVAL_TIMERS_BATCH_SIZE', 100, 1, 500),
    dailySummaryIntervalMs: int(env, 'DAILY_SUMMARY_INTERVAL_MS', 60_000, 1000, 3_600_000),
    dailySummaryBatchSize: int(env, 'DAILY_SUMMARY_BATCH_SIZE', 50, 1, 500),
    reportSchedulesIntervalMs: int(env, 'REPORT_SCHEDULES_INTERVAL_MS', 60_000, 1000, 3_600_000),
    reportSchedulesBatchSize: int(env, 'REPORT_SCHEDULES_BATCH_SIZE', 50, 1, 500),
    aiRetentionIntervalMs: int(env, 'AI_RETENTION_INTERVAL_MS', 3_600_000, 1000, 86_400_000),
    aiRetentionBatchSize: int(env, 'AI_RETENTION_BATCH_SIZE', 100, 1, 500),
    aiRetentionPendingSeconds: int(env, 'AI_RETENTION_PENDING_SECONDS', 900, 60, 86_400),
    chatRetentionIntervalMs: int(env, 'CHAT_RETENTION_INTERVAL_MS', 3_600_000, 1000, 86_400_000),
    chatRetentionBatchSize: int(env, 'CHAT_RETENTION_BATCH_SIZE', 100, 1, 500),
    chatRetentionThreads: int(env, 'CHAT_RETENTION_THREADS', 200, 1, 1000),
    fileRetentionIntervalMs: int(env, 'FILE_RETENTION_INTERVAL_MS', 3_600_000, 1000, 86_400_000),
    fileRetentionBatchSize: int(env, 'FILE_RETENTION_BATCH_SIZE', 100, 1, 500),
    fileRetentionObjects: int(env, 'FILE_RETENTION_OBJECTS', 50, 1, 500),
    filePurgeAfterDays: int(env, 'FILE_PURGE_AFTER_DAYS', 30, 1, 3650),
    supportAccessExpiryIntervalMs: int(
      env,
      'SUPPORT_ACCESS_EXPIRY_INTERVAL_MS',
      60_000,
      1000,
      3_600_000,
    ),
    supportAccessExpiryBatchSize: int(env, 'SUPPORT_ACCESS_EXPIRY_BATCH_SIZE', 100, 1, 500),
    automationTimersIntervalMs: int(env, 'AUTOMATION_TIMERS_INTERVAL_MS', 30_000, 1000, 3_600_000),
    automationTimersBatchSize: int(env, 'AUTOMATION_TIMERS_BATCH_SIZE', 100, 1, 500),
    recurringTasksIntervalMs: int(env, 'RECURRING_TASKS_INTERVAL_MS', 30_000, 1000, 3_600_000),
    recurringTasksBatchSize: int(env, 'RECURRING_TASKS_BATCH_SIZE', 100, 1, 500),
    recurringTasksMaxPerTemplate: int(env, 'RECURRING_TASKS_MAX_PER_TEMPLATE', 10, 1, 100),
    recurringTasksCatchUpMs: int(
      env,
      'RECURRING_TASKS_CATCH_UP_MS',
      7 * 86_400_000,
      60_000,
      90 * 86_400_000,
    ),
  };
}
