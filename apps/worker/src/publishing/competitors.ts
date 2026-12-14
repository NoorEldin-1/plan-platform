import type { PrismaClient } from '@plan/database';
import {
  AccountDisconnectedError,
  PgAccountLock,
  ProviderError,
  ReauthorizationRequiredError,
  TokenManager,
  competitorSupport,
  type ProviderAdapter,
  type ProviderId,
  type TenantSqlRunner,
} from '@plan/social-connectors';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import type { PublishingConfig } from './config.js';

/**
 * Competitor tracking: reads the public figures of followed accounts and appends one snapshot per check
 * (spec: "use data the platform and account permit; show blocked and unavailable capabilities in context").
 *
 *  - discovery (`plan_competitors_due`) is a read-only cross-tenant scan returning ids only;
 *  - the read uses the token of a CONNECTED account of the same provider (the brand's own first), and only when the
 *    competitor-support matrix says `verified` for that provider and account type. `not_verified` / `unsupported` are
 *    recorded as skipped and the provider is never called; no connected account at all is recorded as `no_account`;
 *  - nothing is scraped: the only source is the provider adapter's official API call;
 *  - a provider rate limit moves `next_check_at` past its Retry-After, transient errors back off, revoked access marks
 *    the account for reauthorization through the token manager, and a handle the provider cannot find is `not_found`
 *    (rechecked rarely) rather than an error loop.
 */
export interface CompetitorCheckResult {
  due: number;
  checked: number;
  skipped: number;
  failed: number;
}

type Status =
  | 'ok'
  | 'rate_limited'
  | 'transient'
  | 'not_found'
  | 'skipped_capability'
  | 'no_account'
  | 'skipped_no_adapter'
  | 'reauthorization_required'
  | 'failed';

const SKIP_RECHECK_SECONDS = 6 * 3600;
const NOT_FOUND_RECHECK_SECONDS = 24 * 3600;

export interface CompetitorTrackerDeps {
  db: PrismaClient;
  logger: Logger;
  config: PublishingConfig;
  now?: () => Date;
}

export class CompetitorTracker {
  private running = false;
  private stopping = false;
  private timer: NodeJS.Timeout | undefined;
  private wake: (() => void) | undefined;
  private current: Promise<void> | undefined;

  constructor(private readonly deps: CompetitorTrackerDeps) {}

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
      let delay = config.competitors.scanIntervalMs;
      try {
        const r = await this.tick();
        failures = 0;
        if (r.due >= config.competitors.batchSize) delay = 0;
      } catch (error) {
        failures += 1;
        delay = Math.min(300_000, config.competitors.scanIntervalMs * 2 ** Math.min(failures, 5));
        logger.error('competitor scan failed', { error: describeError(error), retryInMs: delay });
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

  /** One scan: checks every competitor that is due. */
  async tick(): Promise<CompetitorCheckResult> {
    const { db, logger, config } = this.deps;
    const rows = await db.$queryRaw<{ organization_id: string; competitor_id: string }[]>`
      SELECT "organization_id"::text, "competitor_id"::text
        FROM plan_competitors_due(${config.competitors.batchSize}::int)`;
    const result: CompetitorCheckResult = { due: rows.length, checked: 0, skipped: 0, failed: 0 };
    for (const row of rows) {
      try {
        const status = await this.checkOne(row.organization_id, row.competitor_id);
        if (status === 'ok') result.checked += 1;
        else if (
          status === 'skipped_capability' ||
          status === 'no_account' ||
          status === 'skipped_no_adapter' ||
          status === 'reauthorization_required' ||
          status === 'not_found'
        )
          result.skipped += 1;
        else result.failed += 1;
      } catch (error) {
        result.failed += 1;
        logger.error('competitor check failed', {
          organizationId: row.organization_id,
          competitorId: row.competitor_id,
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

  /** Checks one competitor now (also the entry point of the tests). */
  async checkOne(org: string, competitorId: string): Promise<Status> {
    const { config } = this.deps;
    const now = (this.deps.now ?? ((): Date => new Date()))();

    const info = await inTenant(this.deps.db, org, async (tx) => {
      const c = await tx.competitorProfile.findFirst({
        where: { organizationId: org, id: competitorId, status: 'active' },
      });
      if (!c) return null;
      const accounts = await tx.socialAccount.findMany({
        where: { organizationId: org, provider: c.provider, status: 'connected' },
        select: { id: true, accountType: true, brandId: true },
        orderBy: [{ connectedAt: 'asc' }, { id: 'asc' }],
      });
      return { c, accounts };
    });
    if (!info) return 'skipped_capability';
    const { c } = info;

    const record = (status: Status, nextInSeconds: number, code: string | null): Promise<Status> =>
      this.record(org, c, now, status, nextInSeconds, code);

    if (info.accounts.length === 0) return record('no_account', SKIP_RECHECK_SECONDS, 'no_account');
    // the brand's own account first, then any other connected account of the organization on that provider
    const ordered = [
      ...info.accounts.filter((a) => a.brandId === c.brandId),
      ...info.accounts.filter((a) => a.brandId !== c.brandId),
    ];
    const source = ordered.find(
      (a) => competitorSupport(c.provider as ProviderId, a.accountType)?.state === 'verified',
    );
    if (!source)
      return record('skipped_capability', SKIP_RECHECK_SECONDS, 'competitors_not_verified');
    const adapter: ProviderAdapter | undefined = config.adapters.get(c.provider as ProviderId);
    if (!adapter?.fetchCompetitor)
      return record('skipped_no_adapter', SKIP_RECHECK_SECONDS, 'provider_not_configured');

    let snap;
    try {
      const token = await this.tokens(org).getAccessToken(source.id, adapter);
      snap = await adapter.fetchCompetitor(token, c.handle);
    } catch (e) {
      if (e instanceof ReauthorizationRequiredError)
        return record('reauthorization_required', SKIP_RECHECK_SECONDS, 'reauthorization_required');
      if (e instanceof AccountDisconnectedError)
        return record('no_account', SKIP_RECHECK_SECONDS, 'account_disconnected');
      if (e instanceof ProviderError) {
        if (e.kind === 'rate_limited') {
          const wait = Math.max(
            Math.ceil((e.retryAfterMs ?? 0) / 1000),
            config.competitors.checkIntervalSeconds,
          );
          return record('rate_limited', wait, 'rate_limited');
        }
        if (e.kind === 'revoked')
          return record('reauthorization_required', SKIP_RECHECK_SECONDS, 'revoked');
        if (e.kind === 'unsupported')
          return record('skipped_capability', SKIP_RECHECK_SECONDS, 'unsupported');
        if (e.kind === 'invalid')
          return record('not_found', NOT_FOUND_RECHECK_SECONDS, 'not_found');
        const backoff = Math.min(
          config.competitors.checkIntervalSeconds,
          60 * 2 ** Math.min(c.consecutiveFailures, 6),
        );
        return record('transient', backoff, e.kind);
      }
      this.deps.logger.warn('competitor fetch failed', {
        organizationId: org,
        competitorId,
        error: describeError(e),
      });
      return record(
        'failed',
        Math.min(config.competitors.checkIntervalSeconds, 300),
        'worker_error',
      );
    }

    const clean = (n: number | null): number | null =>
      n !== null && Number.isFinite(n) && n >= 0 ? n : null;
    await inTenant(this.deps.db, org, async (tx) => {
      await tx.competitorSnapshot.createMany({
        data: [
          {
            organizationId: org,
            competitorId: c.id,
            socialAccountId: source.id,
            collectedAt: now,
            followers: clean(snap.followers) === null ? null : BigInt(Math.floor(snap.followers!)),
            mediaCount:
              clean(snap.mediaCount) === null ? null : BigInt(Math.floor(snap.mediaCount!)),
            avgLikes: clean(snap.avgLikes),
            avgComments: clean(snap.avgComments),
            sampledPosts: Math.max(0, Math.floor(snap.sampledPosts) || 0),
          },
        ],
        skipDuplicates: true,
      });
      await tx.competitorProfile.updateMany({
        where: { organizationId: org, id: c.id },
        data: {
          providerProfileId: snap.providerProfileId.slice(0, 200),
          displayName: (snap.displayName || c.displayName).slice(0, 200),
        },
      });
    });
    return record('ok', config.competitors.checkIntervalSeconds, null);
  }

  private async record(
    org: string,
    c: { id: string; consecutiveFailures: number },
    now: Date,
    status: Status,
    nextInSeconds: number,
    code: string | null,
  ): Promise<Status> {
    const failing = status === 'transient' || status === 'failed' || status === 'rate_limited';
    await inTenant(this.deps.db, org, async (tx) => {
      await tx.competitorProfile.updateMany({
        where: { organizationId: org, id: c.id },
        data: {
          lastCheckedAt: now,
          nextCheckAt: new Date(now.getTime() + nextInSeconds * 1000),
          lastStatus: status,
          lastErrorCode: code,
          consecutiveFailures: failing ? c.consecutiveFailures + 1 : 0,
        },
      });
    });
    return status;
  }
}
