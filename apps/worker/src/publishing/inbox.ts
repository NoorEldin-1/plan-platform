import type { PrismaClient } from '@plan/database';
import {
  AccountDisconnectedError,
  PgAccountLock,
  ProviderError,
  ReauthorizationRequiredError,
  TokenManager,
  collectPages,
  dedupeEvents,
  isCapabilityAvailable,
  type InboxEvent,
  type ProviderAdapter,
  type ProviderId,
  type TenantSqlRunner,
} from '@plan/social-connectors';
import { createWorkerFeatureFlags, type WorkerFeatureFlags } from '../feature-flags.js';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import type { PublishingConfig } from './config.js';

/**
 * Polls the community inbox (comments, messages, mentions) of connected accounts and appends the events to
 * `social_inbox_items` (spec: "fetch supported metrics or conversation events with pagination, deduplicate API or
 * webhook updates").
 *
 *  - discovery (`plan_inbox_due`) is a read-only cross-tenant scan returning account ids only;
 *  - an organization with the `studio.inbox` feature off is not polled (recorded as skipped, rechecked later);
 *  - an account is polled only when the capability matrix says `comments` or `messages` is VERIFIED for its provider and
 *    account type (`not_verified` and `unsupported` are recorded as skipped, never called) and an adapter is configured;
 *  - tokens come from the token manager the publisher uses (refresh under the per-account lock);
 *  - events are deduplicated by provider event id (inside the pages read and, in the database, per account), so an
 *    event delivered twice by the API or a webhook is stored once. An already stored item is never changed;
 *  - a provider rate limit moves `next_pull_at` past its Retry-After; transient errors back off; revoked access marks the
 *    account for reauthorization through the token manager. Nothing here can fail a publishing job.
 */
export interface InboxPullResult {
  due: number;
  pulled: number;
  skipped: number;
  failed: number;
  items: number;
}

const SKIP_RECHECK_SECONDS = 24 * 3600;
const FLAG_RECHECK_SECONDS = 3600;
const REAUTH_RECHECK_SECONDS = 3600;
const KINDS = new Set(['comment', 'message', 'mention']);

type PullStatus =
  | 'ok'
  | 'rate_limited'
  | 'transient'
  | 'skipped_capability'
  | 'skipped_no_adapter'
  | 'skipped_not_connected'
  | 'reauthorization_required'
  | 'failed';

export interface InboxPullerDeps {
  db: PrismaClient;
  logger: Logger;
  config: PublishingConfig;
  flags?: WorkerFeatureFlags;
  now?: () => Date;
}

export class InboxPuller {
  private running = false;
  private stopping = false;
  private timer: NodeJS.Timeout | undefined;
  private wake: (() => void) | undefined;
  private current: Promise<void> | undefined;
  private readonly flags: WorkerFeatureFlags;

  constructor(private readonly deps: InboxPullerDeps) {
    this.flags = deps.flags ?? createWorkerFeatureFlags(deps.db);
  }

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
      let delay = config.inbox.scanIntervalMs;
      try {
        const r = await this.tick();
        failures = 0;
        if (r.due >= config.inbox.batchSize) delay = 0;
      } catch (error) {
        failures += 1;
        delay = Math.min(300_000, config.inbox.scanIntervalMs * 2 ** Math.min(failures, 5));
        logger.error('inbox scan failed', { error: describeError(error), retryInMs: delay });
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

  /** One scan: polls every account that is due. */
  async tick(): Promise<InboxPullResult> {
    const { db, logger, config } = this.deps;
    const rows = await db.$queryRaw<{ organization_id: string; social_account_id: string }[]>`
      SELECT "organization_id"::text, "social_account_id"::text
        FROM plan_inbox_due(${config.inbox.batchSize}::int)`;
    const result: InboxPullResult = {
      due: rows.length,
      pulled: 0,
      skipped: 0,
      failed: 0,
      items: 0,
    };
    for (const row of rows) {
      try {
        const r = await this.pullAccount(row.organization_id, row.social_account_id);
        if (r.status === 'ok') {
          result.pulled += 1;
          result.items += r.stored;
        } else if (r.status.startsWith('skipped') || r.status === 'reauthorization_required') {
          result.skipped += 1;
        } else {
          result.failed += 1;
        }
      } catch (error) {
        result.failed += 1;
        logger.error('inbox pull failed', {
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

  /** Polls one account now (also the entry point of the tests). */
  async pullAccount(
    org: string,
    accountId: string,
  ): Promise<{ status: PullStatus; stored: number }> {
    const { config } = this.deps;
    const now = (this.deps.now ?? ((): Date => new Date()))();

    const info = await inTenant(this.deps.db, org, async (tx) => {
      const account = await tx.socialAccount.findFirst({
        where: { organizationId: org, id: accountId },
        select: { provider: true, accountType: true, status: true },
      });
      if (!account) return null;
      const pull = await tx.socialInboxPull.findFirst({
        where: { organizationId: org, socialAccountId: accountId },
        select: { consecutiveFailures: true },
      });
      return {
        provider: account.provider as ProviderId,
        accountType: account.accountType,
        status: account.status,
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
    if (!(await this.flags.isEnabled(org, 'studio.inbox'))) {
      return record('skipped_capability', FLAG_RECHECK_SECONDS, 'feature_disabled');
    }
    // not_verified / unsupported: the capability is switched off, so the provider is never called
    if (
      !isCapabilityAvailable(info.provider, info.accountType, 'comments') &&
      !isCapabilityAvailable(info.provider, info.accountType, 'messages')
    ) {
      return record('skipped_capability', SKIP_RECHECK_SECONDS, 'inbox_not_verified');
    }
    const adapter: ProviderAdapter | undefined = config.adapters.get(info.provider);
    if (!adapter)
      return record('skipped_no_adapter', SKIP_RECHECK_SECONDS, 'provider_not_configured');

    let events: InboxEvent[];
    try {
      const token = await this.tokens(org).getAccessToken(accountId, adapter);
      events = dedupeEvents(
        await collectPages((cursor) => adapter.fetchInbox(token, cursor), config.inbox.maxPages),
      );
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
            config.inbox.pullIntervalSeconds,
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
          config.inbox.pullIntervalSeconds,
          60 * 2 ** Math.min(info.failures, 6),
        );
        return record(e.kind === 'transient' ? 'transient' : 'failed', backoff, e.kind);
      }
      this.deps.logger.warn('inbox fetch failed', {
        organizationId: org,
        accountId,
        error: describeError(e),
      });
      return record('failed', Math.min(config.inbox.pullIntervalSeconds, 300), 'worker_error');
    }

    const valid = events.filter((e) => KINDS.has(e.kind) && e.id.length > 0 && e.id.length <= 300);
    const stored = await inTenant(this.deps.db, org, async (tx) => {
      if (valid.length === 0) return 0;
      const created = await tx.socialInboxItem.createMany({
        data: valid.map((e) => {
          const at = new Date(e.at);
          return {
            organizationId: org,
            socialAccountId: accountId,
            provider: info.provider,
            providerEventId: e.id,
            kind: e.kind,
            author: (e.from || 'unknown').slice(0, 200),
            body: e.text.slice(0, 10_000),
            occurredAt: Number.isNaN(at.getTime()) ? now : at,
          };
        }),
        skipDuplicates: true,
      });
      return created.count;
    });
    return record('ok', config.inbox.pullIntervalSeconds, null, stored);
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
        INSERT INTO social_inbox_pulls (organization_id, social_account_id, last_attempt_at, next_pull_at, last_status, last_error_code, consecutive_failures, items_stored)
        VALUES (${org}::uuid, ${accountId}::uuid, ${now}, ${next}, ${status}, ${code}, ${failures}, ${stored})
        ON CONFLICT (organization_id, social_account_id) DO UPDATE SET
          last_attempt_at = EXCLUDED.last_attempt_at, next_pull_at = EXCLUDED.next_pull_at,
          last_status = EXCLUDED.last_status, last_error_code = EXCLUDED.last_error_code,
          consecutive_failures = EXCLUDED.consecutive_failures,
          items_stored = social_inbox_pulls.items_stored + EXCLUDED.items_stored`;
    });
    return { status, stored };
  }
}
