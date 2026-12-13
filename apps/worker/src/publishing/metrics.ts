import type { PrismaClient } from '@plan/database';
import {
  AccountDisconnectedError,
  PgAccountLock,
  ProviderError,
  ReauthorizationRequiredError,
  TokenManager,
  isCapabilityAvailable,
  type MetricPoint,
  type ProviderAdapter,
  type ProviderId,
  type TenantSqlRunner,
} from '@plan/social-connectors';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import type { PublishingConfig } from './config.js';

/**
 * Pulls provider metrics for published posts (spec "Measure": pull metrics where authorized) and appends them to
 * `social_metrics`.
 *
 *  - discovery (`plan_metrics_due`) is a read-only cross-tenant scan returning account ids only: accounts with a
 *    published post (with a provider id) that were never pulled, are due, or have a newer post since the last pull;
 *  - an account is pulled only when the capability matrix says `analytics` is VERIFIED for its provider and account
 *    type (`not_verified` and `unsupported` are recorded as skipped, never called) and an adapter is configured;
 *  - tokens come from the same token manager the publisher uses (refresh under the per-account lock);
 *  - a reading is stored only for a post this platform published and knows the provider id of. Points for any other id
 *    are ignored, and a post published without an id (`metrics_link_pending`) gets none: an id is never guessed;
 *  - readings are append-only and idempotent per fetch window: the provider event id is `post:metric:window start`, so a
 *    repeated or concurrent pull of the same window stores nothing twice;
 *  - a provider rate limit moves `next_pull_at` past its Retry-After; transient errors back off; revoked access marks
 *    the account for reauthorization through the token manager. Nothing here can fail a publishing job.
 *    Limits are tracked PER ACCOUNT: a provider-wide limit makes each account of that provider hit it once before it
 *    backs off. That is fine for the mock provider; a real adapter needs a per-provider backoff shared by the
 *    accounts of one batch (follow-up when the first real provider is enabled).
 *  - a second reading inside the same fetch window is dropped by design (the unique event id), so the latest stored
 *    reading is at most one window old.
 */
export interface MetricsPullResult {
  due: number;
  pulled: number;
  skipped: number;
  failed: number;
  readings: number;
}

const MAX_PAGES = 20;
const SKIP_RECHECK_SECONDS = 24 * 3600;
const REAUTH_RECHECK_SECONDS = 3600;

type PullStatus =
  | 'ok'
  | 'rate_limited'
  | 'transient'
  | 'skipped_capability'
  | 'skipped_no_adapter'
  | 'skipped_not_connected'
  | 'reauthorization_required'
  | 'failed';

interface AccountInfo {
  provider: ProviderId;
  accountType: string;
  status: string;
  /** provider post id -> true, for the posts this platform published on the account. */
  known: Set<string>;
  failures: number;
}

export interface MetricsPullerDeps {
  db: PrismaClient;
  logger: Logger;
  config: PublishingConfig;
  now?: () => Date;
}

export class MetricsPuller {
  private running = false;
  private stopping = false;
  private timer: NodeJS.Timeout | undefined;
  private wake: (() => void) | undefined;
  private current: Promise<void> | undefined;

  constructor(private readonly deps: MetricsPullerDeps) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.current = this.loop();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.wake?.();
    await this.current;
    this.running = false;
  }

  private async loop(): Promise<void> {
    const { logger, config } = this.deps;
    let failures = 0;
    while (!this.stopping) {
      let delay = config.metrics.scanIntervalMs;
      try {
        const r = await this.tick();
        failures = 0;
        if (r.due >= config.metrics.batchSize) delay = 0;
      } catch (error) {
        failures += 1;
        delay = Math.min(300_000, config.metrics.scanIntervalMs * 2 ** Math.min(failures, 5));
        logger.error('metrics scan failed', { error: describeError(error), retryInMs: delay });
      }
      if (this.stopping) break;
      if (delay > 0) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          this.timer = setTimeout(resolve, delay);
        });
        this.wake = undefined;
      }
    }
  }

  /** One scan: pulls every account that needs it. */
  async tick(): Promise<MetricsPullResult> {
    const { db, logger, config } = this.deps;
    const m = config.metrics;
    const rows = await db.$queryRaw<{ organization_id: string; social_account_id: string }[]>`
      SELECT "organization_id"::text, "social_account_id"::text
        FROM plan_metrics_due(${m.lookbackDays}::int, ${m.minGapSeconds}::int, ${m.batchSize}::int)`;
    const result: MetricsPullResult = {
      due: rows.length,
      pulled: 0,
      skipped: 0,
      failed: 0,
      readings: 0,
    };
    for (const row of rows) {
      try {
        const r = await this.pullAccount(row.organization_id, row.social_account_id);
        if (r.status === 'ok') {
          result.pulled += 1;
          result.readings += r.stored;
        } else if (r.status.startsWith('skipped') || r.status === 'reauthorization_required') {
          result.skipped += 1;
        } else {
          result.failed += 1;
        }
      } catch (error) {
        result.failed += 1;
        logger.error('metrics pull failed', {
          organizationId: row.organization_id,
          accountId: row.social_account_id,
          error: describeError(error),
        });
      }
    }
    return result;
  }

  private tokens(org: string): TokenManager {
    const runner: TenantSqlRunner = (fn) => inTenant(this.deps.db, org, (tx) => fn(tx));
    return new TokenManager({ lock: new PgAccountLock(runner, org, this.deps.config.keyring) });
  }

  /** Pulls one account now (also the entry point of the tests). */
  async pullAccount(
    org: string,
    accountId: string,
  ): Promise<{ status: PullStatus; stored: number }> {
    const { config } = this.deps;
    const now = (this.deps.now ?? ((): Date => new Date()))();
    const intervalMs = config.metrics.pullIntervalSeconds * 1000;
    const windowStart = new Date(Math.floor(now.getTime() / intervalMs) * intervalMs);
    const windowEnd = new Date(windowStart.getTime() + intervalMs);

    const info = await inTenant(this.deps.db, org, async (tx): Promise<AccountInfo | null> => {
      const account = await tx.socialAccount.findFirst({
        where: { organizationId: org, id: accountId },
      });
      if (!account) return null;
      const jobs = await tx.publishingJob.findMany({
        where: {
          organizationId: org,
          socialAccountId: accountId,
          status: 'published',
          providerPostId: { not: null },
          publishedAt: { gt: new Date(now.getTime() - config.metrics.lookbackDays * 86_400_000) },
        },
        select: { providerPostId: true },
      });
      const pull = await tx.socialMetricPull.findFirst({
        where: { organizationId: org, socialAccountId: accountId },
        select: { consecutiveFailures: true },
      });
      return {
        provider: account.provider as ProviderId,
        accountType: account.accountType,
        status: account.status,
        known: new Set(jobs.flatMap((j) => (j.providerPostId ? [j.providerPostId] : []))),
        failures: pull?.consecutiveFailures ?? 0,
      };
    });
    if (!info) return { status: 'skipped_not_connected', stored: 0 };

    const record = (
      status: PullStatus,
      nextInSeconds: number,
      code: string | null,
      stored = 0,
    ): Promise<{ status: PullStatus; stored: number }> =>
      this.record(org, accountId, now, status, nextInSeconds, code, stored, info.failures);

    if (info.status !== 'connected') {
      return record(
        info.status === 'reauthorization_required'
          ? 'reauthorization_required'
          : 'skipped_not_connected',
        REAUTH_RECHECK_SECONDS,
        info.status,
      );
    }
    // not_verified / unsupported: the capability is switched off, so the provider is never called
    if (!isCapabilityAvailable(info.provider, info.accountType, 'analytics')) {
      return record('skipped_capability', SKIP_RECHECK_SECONDS, 'analytics_not_verified');
    }
    const adapter: ProviderAdapter | undefined = config.adapters.get(info.provider);
    if (!adapter)
      return record('skipped_no_adapter', SKIP_RECHECK_SECONDS, 'provider_not_configured');
    if (info.known.size === 0) {
      return record('ok', config.metrics.pullIntervalSeconds, null, 0);
    }

    const points: MetricPoint[] = [];
    try {
      const token = await this.tokens(org).getAccessToken(accountId, adapter);
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const res = await adapter.fetchMetrics(token, cursor);
        points.push(...res.items);
        if (!res.nextCursor) break;
        cursor = res.nextCursor;
      }
    } catch (e) {
      if (e instanceof ReauthorizationRequiredError) {
        return record(
          'reauthorization_required',
          REAUTH_RECHECK_SECONDS,
          'reauthorization_required',
        );
      }
      if (e instanceof AccountDisconnectedError) {
        return record('skipped_not_connected', SKIP_RECHECK_SECONDS, 'account_disconnected');
      }
      if (e instanceof ProviderError) {
        if (e.kind === 'rate_limited') {
          const wait = Math.max(
            Math.ceil((e.retryAfterMs ?? 0) / 1000),
            config.metrics.pullIntervalSeconds,
          );
          return record('rate_limited', wait, 'rate_limited');
        }
        if (e.kind === 'revoked') {
          return record('reauthorization_required', REAUTH_RECHECK_SECONDS, 'revoked');
        }
        if (e.kind === 'unsupported') {
          return record('skipped_capability', SKIP_RECHECK_SECONDS, 'unsupported');
        }
        const backoff = Math.min(
          config.metrics.pullIntervalSeconds,
          60 * 2 ** Math.min(info.failures, 6),
        );
        return record(e.kind === 'transient' ? 'transient' : 'failed', backoff, e.kind);
      }
      this.deps.logger.warn('metrics fetch failed', {
        organizationId: org,
        accountId,
        error: describeError(e),
      });
      return record('failed', Math.min(config.metrics.pullIntervalSeconds, 300), 'worker_error');
    }

    const mine = points.filter((p) => info.known.has(p.providerPostId) && Number.isFinite(p.value));
    const stored = await inTenant(this.deps.db, org, async (tx) => {
      if (mine.length === 0) return 0;
      const created = await tx.socialMetric.createMany({
        data: mine.map((p) => {
          const at = new Date(p.collectedAt);
          return {
            organizationId: org,
            socialAccountId: accountId,
            provider: info.provider,
            providerPostId: p.providerPostId,
            metric: p.metric.slice(0, 100),
            value: p.value,
            snapshotAt: Number.isNaN(at.getTime()) ? now : at,
            windowStart,
            windowEnd,
            providerEventId: `${p.providerPostId}:${p.metric}:${windowStart.toISOString()}`.slice(
              0,
              300,
            ),
          };
        }),
        skipDuplicates: true,
      });
      return created.count;
    });
    return record('ok', config.metrics.pullIntervalSeconds, null, stored);
  }

  private async record(
    org: string,
    accountId: string,
    now: Date,
    status: PullStatus,
    nextInSeconds: number,
    code: string | null,
    stored: number,
    previousFailures: number,
  ): Promise<{ status: PullStatus; stored: number }> {
    const failing = status === 'transient' || status === 'failed' || status === 'rate_limited';
    const failures = failing ? previousFailures + 1 : 0;
    const next = new Date(now.getTime() + nextInSeconds * 1000);
    await inTenant(this.deps.db, org, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO social_metric_pulls (organization_id, social_account_id, last_attempt_at, next_pull_at, last_status, last_error_code, consecutive_failures, readings_stored)
        VALUES (${org}::uuid, ${accountId}::uuid, ${now}, ${next}, ${status}, ${code}, ${failures}, ${stored})
        ON CONFLICT (organization_id, social_account_id) DO UPDATE SET
          last_attempt_at = EXCLUDED.last_attempt_at, next_pull_at = EXCLUDED.next_pull_at,
          last_status = EXCLUDED.last_status, last_error_code = EXCLUDED.last_error_code,
          consecutive_failures = EXCLUDED.consecutive_failures,
          readings_stored = social_metric_pulls.readings_stored + EXCLUDED.readings_stored`;
    });
    return { status, stored };
  }
}
