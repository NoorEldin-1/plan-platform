import { getMetrics } from '@plan/observability';
import { randomUUID } from 'node:crypto';
import type { PrismaClient, Tx } from '@plan/database';
import { validateNotifyContent } from '@plan/notifications';
import {
  AttemptSupersededError,
  IdempotencyKeyReuseError,
  MAX_AUTO_LOOKUPS,
  MAX_PENDING_POLLS,
  PgAccountLock,
  PgAttemptStore,
  TokenManager,
  isCapabilityAvailable,
  lookupDelayMs,
  publishIdempotent,
  reconcileAttempt,
  sanitizeMessage,
  type AttemptRecord,
  type JobEventKind,
  type JobStatus,
  type MediaRef,
  type ProviderAdapter,
  type ProviderId,
  type PublishResult,
  type ReconcileResult,
  type RetryPolicy,
  type TenantSqlRunner,
} from '@plan/social-connectors';
import type { ObjectStore } from '@plan/storage';
import { describeError, type Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import type { PublishingConfig } from './config.js';
import { mayStillPublish, type MemberGrantRow } from './permissions.js';

/**
 * The publishing worker (spec "Scheduling and retry semantics"). Safe with any number of workers:
 *
 *  - discovery (`plan_publishing_due`) is a read-only cross-tenant scan returning job ids only;
 *  - every job change happens in a tenant transaction that locks the POST first (`plan_publishing_lock_post`, the same
 *    order the API uses) and re-reads the job under that lock, so a claim, a cancel, a reschedule and a material edit
 *    of the same post are serialized;
 *  - the CLAIM is one such transaction: the job must still be due and pending, then everything is rechecked (post still
 *    approved at the job's revision and version, account connected and still assigned to the brand, capability
 *    verified, the member who scheduled still allowed); the job becomes `running` with a fresh claim token;
 *  - the SEND happens with no transaction open, through the idempotent attempt ledger (one provider post per key);
 *  - the FINISH transaction only applies when the job is still `running` with OUR claim token (fencing): a recovery
 *    that took over in the meantime wins;
 *  - a job `running` for longer than `stuckAfterSeconds` (crash after claim) is recovered from the attempt ledger:
 *    nothing claimed there = nothing sent = safe to run again; an unfinished send = reconciliation required.
 */
export interface PublishingRunnerDeps {
  db: PrismaClient;
  logger: Logger;
  config: PublishingConfig;
  /** Signs media download URLs for the provider. Absent: posts with media fail with `media_unavailable`. */
  objectStore?: ObjectStore;
  /** Injected by tests (deterministic jitter). */
  retryPolicy?: RetryPolicy;
}

export interface PublishingTickResult {
  due: number;
  ran: number;
  reconciled: number;
  recovered: number;
  skipped: number;
  failed: number;
}

interface DueRow {
  organization_id: string;
  job_id: string;
  kind: 'run' | 'reconcile' | 'stuck';
}

interface LockedPost {
  status: string;
  revision: number;
  approved_version_id: string | null;
  brand_id: string;
}

type JobRow = Awaited<ReturnType<Tx['publishingJob']['findFirstOrThrow']>>;

interface SnapshotMedia {
  assetVersionId: string;
  fileId: string;
  sha256: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'image' | 'video' | 'document';
}
interface SnapshotVariant {
  socialAccountId: string;
  copy: string;
  media: SnapshotMedia[];
}

/** What a job change writes. */
interface JobChange {
  status: JobStatus;
  runAt: Date | null;
  code: string | null;
  message?: string | null;
  providerPostId?: string;
  providerUrl?: string;
  published?: boolean;
  resetReconcile?: boolean;
  event: JobEventKind;
}

/** Runs of one job that may end in an error on our side before the job fails (and alerts) instead of looping. */
export const MAX_WORKER_ERROR_RUNS = 10;
const WORKER_ERROR_CODES = new Set(['worker_error']);
/** Outcomes caused by the social account's token (counted for the token-failure alert). */
const TOKEN_FAILURE_CODES = new Set([
  'reauthorization_required',
  'account_disconnected',
  'token_refresh_failed',
]);

class RecheckFailure extends Error {
  constructor(
    readonly status: 'failed' | 'cancelled',
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const ALERT_COPY: Record<
  'failed' | 'reconciliation_required',
  { en: string; ar: string; bodyEn: string; bodyAr: string }
> = {
  failed: {
    en: 'A scheduled post failed to publish',
    ar: 'تعذر نشر منشور مجدول',
    bodyEn: 'Open the publishing queue to see the reason and retry.',
    bodyAr: 'افتح قائمة النشر لمعرفة السبب وإعادة المحاولة.',
  },
  reconciliation_required: {
    en: 'A post may or may not have been published',
    ar: 'قد يكون المنشور نُشر أو لم يُنشر',
    bodyEn:
      'The provider did not confirm the result. Check the account, then resolve it in the publishing queue.',
    bodyAr: 'لم تؤكد المنصة النتيجة. تحقق من الحساب ثم حدد النتيجة في قائمة النشر.',
  },
};

export class PublishingRunner {
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private stopping = false;
  private current: Promise<void> = Promise.resolve();
  private wake: (() => void) | undefined;
  private consecutiveFailures = 0;

  constructor(private readonly deps: PublishingRunnerDeps) {}

  /**
   * Jobs claimed but not finished within the stuck threshold (the `plan_publishing_jobs_stalled` gauge): a dedicated,
   * unlimited count (`plan_publishing_stalled_count`), not the capped due-scan.
   */
  async countStalled(): Promise<number> {
    const { db, config } = this.deps;
    const rows = await db.$queryRaw<{ n: number }[]>`
      SELECT plan_publishing_stalled_count(${config.stuckAfterSeconds}::int) AS "n"`;
    return Number(rows[0]?.n ?? 0);
  }

  /** Runs `fn` in the tenant's transaction; side effects registered with `afterCommit` run only once it committed. */
  private async tenantTx<T>(org: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const hooks: (() => void)[] = [];
    const result = await inTenant(this.deps.db, org, (tx) => {
      hooks.length = 0;
      this.commitHooks.set(tx, hooks);
      return fn(tx);
    });
    for (const hook of hooks) hook();
    return result;
  }
  private readonly commitHooks = new WeakMap<object, (() => void)[]>();

  // ---- scan ---------------------------------------------------------------------------------------------

  /** One scan. Public so tests and operators can drive it deterministically. */
  async tick(): Promise<PublishingTickResult> {
    const { db, logger, config } = this.deps;
    const result: PublishingTickResult = {
      due: 0,
      ran: 0,
      reconciled: 0,
      recovered: 0,
      skipped: 0,
      failed: 0,
    };
    const rows = await db.$queryRaw<DueRow[]>`
      SELECT "organization_id"::text, "job_id"::text, "kind"
        FROM plan_publishing_due(${config.stuckAfterSeconds}::int, ${config.batchSize}::int)`;
    result.due = rows.length;
    for (const row of rows) {
      try {
        const done =
          row.kind === 'run'
            ? await this.runJob(row.organization_id, row.job_id)
            : row.kind === 'reconcile'
              ? await this.reconcileJob(row.organization_id, row.job_id)
              : await this.recoverStuck(row.organization_id, row.job_id);
        if (!done) result.skipped += 1;
        else if (row.kind === 'run') result.ran += 1;
        else if (row.kind === 'reconcile') result.reconciled += 1;
        else result.recovered += 1;
      } catch (error) {
        result.failed += 1;
        logger.error('publishing job step failed', {
          organizationId: row.organization_id,
          jobId: row.job_id,
          kind: row.kind,
          error: describeError(error),
        });
      }
    }
    return result;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.current = this.loop();
  }

  /** Stops scanning and waits for the scan in flight (a send in flight finishes; its outcome is recorded). */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.wake?.();
    await this.current;
    this.running = false;
  }

  private async loop(): Promise<void> {
    const { logger, config } = this.deps;
    while (!this.stopping) {
      let delay = config.intervalMs;
      try {
        const r = await this.tick();
        this.consecutiveFailures = 0;
        if (r.due >= config.batchSize) delay = 0; // more is waiting
      } catch (error) {
        this.consecutiveFailures += 1;
        delay = Math.min(60_000, config.intervalMs * 2 ** Math.min(this.consecutiveFailures, 5));
        logger.error('publishing scan failed', { error: describeError(error), retryInMs: delay });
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

  // ---- building blocks ------------------------------------------------------------------------------------

  private runner(org: string): TenantSqlRunner {
    return (fn) => this.tenantTx(org, (tx) => fn(tx));
  }

  private attempts(org: string): PgAttemptStore {
    return new PgAttemptStore(this.runner(org), org);
  }

  private tokens(org: string): TokenManager {
    return new TokenManager({
      lock: new PgAccountLock(this.runner(org), org, this.deps.config.keyring),
    });
  }

  private async lockPost(tx: Tx, org: string, postId: string): Promise<LockedPost | undefined> {
    const rows = await tx.$queryRaw<LockedPost[]>`
      SELECT "status", "revision", "approved_version_id"::text, "brand_id"::text
        FROM plan_publishing_lock_post(${org}::uuid, ${postId}::uuid)`;
    return rows[0];
  }

  /** Locks the post of a job, then re-reads the job under that lock. */
  private async lockJob(tx: Tx, org: string, jobId: string) {
    const peek = await tx.publishingJob.findFirst({
      where: { organizationId: org, id: jobId },
      select: { postId: true },
    });
    if (!peek) return undefined;
    const post = await this.lockPost(tx, org, peek.postId);
    const job = await tx.publishingJob.findFirst({ where: { organizationId: org, id: jobId } });
    if (!post || !job) return undefined;
    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    return { post, job, now: clock?.now ?? new Date() };
  }

  private correlation(jobId: string): string {
    return `publishing:${jobId}`;
  }

  private async settle(tx: Tx, org: string, postId: string, jobId: string): Promise<void> {
    await tx.$executeRaw`SELECT plan_publishing_settle_post(${org}::uuid, ${postId}::uuid, ${this.correlation(jobId)}::text)`;
  }

  private async event(
    tx: Tx,
    job: JobRow,
    kind: JobEventKind,
    to: string | null,
    code: string | null,
    message?: string | null,
  ): Promise<void> {
    await tx.publishingJobEvent.create({
      data: {
        organizationId: job.organizationId,
        jobId: job.id,
        kind,
        attemptNo: job.attemptCount,
        fromStatus: job.status,
        toStatus: to,
        code,
        message: sanitizeMessage(message),
      },
    });
  }

  /** Applies a change to a job (already locked and verified by the caller), records it, alerts, settles the post. */
  private async apply(tx: Tx, job: JobRow, change: JobChange, now: Date): Promise<void> {
    const final =
      change.status === 'published' || change.status === 'failed' || change.status === 'cancelled';
    await tx.publishingJob.update({
      where: { organizationId_id: { organizationId: job.organizationId, id: job.id } },
      data: {
        status: change.status,
        runAt: change.runAt,
        claimToken: null,
        lastErrorCode: change.code,
        lastErrorMessage: sanitizeMessage(change.message ?? null),
        ...(change.providerPostId !== undefined ? { providerPostId: change.providerPostId } : {}),
        ...(change.providerUrl !== undefined ? { providerUrl: change.providerUrl } : {}),
        ...(change.published ? { publishedAt: now } : {}),
        ...(change.resetReconcile ? { reconcileCount: 0 } : {}),
        ...(final ? { finishedAt: now } : {}),
      },
    });
    await this.event(tx, job, change.event, change.status, change.code, change.message);
    if (change.code !== null && TOKEN_FAILURE_CODES.has(change.code)) {
      this.commitHooks.get(tx)?.push(() => getMetrics().socialTokenFailures.inc());
    }
    if (
      (change.status === 'failed' || change.status === 'reconciliation_required') &&
      job.status !== change.status
    ) {
      await this.alert(tx, job, change.status, change.code);
    }
    await this.settle(tx, job.organizationId, job.postId, job.id);
  }

  /** Tells the member who scheduled (in-app + e-mail per preferences). */
  private async alert(
    tx: Tx,
    job: JobRow,
    status: 'failed' | 'reconciliation_required',
    code: string | null,
  ): Promise<void> {
    const copy = ALERT_COPY[status];
    const content = validateNotifyContent({
      eventType: `publishing.job.${status}`,
      category: 'publish',
      title: { en: copy.en, ar: copy.ar },
      body: { en: copy.bodyEn, ar: copy.bodyAr },
      link: `/studio/queue?job=${job.id}`,
      resource: { type: 'publishing_job', id: job.id },
      data: {
        postId: job.postId,
        accountId: job.socialAccountId,
        provider: job.provider,
        code,
        testMode: job.testMode,
      },
      dedupKey: `publishing:${job.id}:${status}:${job.attemptCount}:${job.reconcileCount}`,
    });
    await tx.$executeRaw`SELECT plan_publishing_alert(${job.organizationId}::uuid, ${job.id}::uuid, ${JSON.stringify(content)}::jsonb)`;
  }

  /** The job's frozen copy and media for its account (from the approved version). */
  private async payloadOf(tx: Tx, job: JobRow): Promise<SnapshotVariant | undefined> {
    const version = await tx.contentVersion.findFirst({
      where: { organizationId: job.organizationId, id: job.versionId },
      select: { snapshot: true },
    });
    const snapshot = version?.snapshot as { variants?: SnapshotVariant[] } | undefined;
    return snapshot?.variants?.find((v) => v.socialAccountId === job.socialAccountId);
  }

  private async mediaRefs(tx: Tx, org: string, media: SnapshotMedia[]): Promise<MediaRef[]> {
    if (media.length === 0) return [];
    const store = this.deps.objectStore;
    if (!store)
      throw new RecheckFailure('failed', 'media_unavailable', 'Media storage is not configured');
    const files = await tx.storedFile.findMany({
      where: { organizationId: org, id: { in: media.map((m) => m.fileId) } },
      select: { id: true, storageKey: true, status: true, sha256: true },
    });
    return media.map((m) => {
      const f = files.find((x) => x.id === m.fileId);
      // the bytes must still be exactly the approved ones (the checksum frozen in the version)
      if (!f || f.status !== 'clean' || f.sha256 !== m.sha256) {
        throw new RecheckFailure(
          'failed',
          'media_unavailable',
          'A media file is missing or not clean',
        );
      }
      if (m.kind === 'document') {
        throw new RecheckFailure('failed', 'media_unsupported', 'Documents cannot be published');
      }
      const signed = store.presignGet(f.storageKey, {
        fileName: m.fileName,
        contentType: m.mimeType,
      });
      return {
        kind: m.kind,
        url: signed.url,
        mimeType: m.mimeType,
        sizeBytes: m.sizeBytes,
        // the signed URL changes on every run; the payload hash uses this stable identity of the approved bytes
        identity: `${m.assetVersionId}:${m.sha256}`,
      };
    });
  }

  // ---- claim + send + finish --------------------------------------------------------------------------------

  /**
   * Runs one due job. Returns false when there was nothing to do (another worker or a person got there first); true
   * when it sent, or when the run-time recheck stopped the job.
   */
  async runJob(org: string, jobId: string): Promise<boolean> {
    const { config } = this.deps;
    const claimToken = randomUUID();
    type Claim = {
      job: JobRow;
      accountType: string;
      scopes: string[];
      adapter: ProviderAdapter;
      text: string;
      media: MediaRef[];
    };
    // a failed recheck is work done too (the job was settled), not "nothing to do"
    let rechecked = false;
    const claim = await this.tenantTx(org, async (tx): Promise<Claim | null> => {
      const locked = await this.lockJob(tx, org, jobId);
      if (!locked) return null;
      const { post, job, now } = locked;
      if (
        (job.status !== 'scheduled' && job.status !== 'retry_wait') ||
        !job.runAt ||
        job.runAt > now
      ) {
        return null;
      }
      try {
        // ---- recheck at run time ----
        if (
          post.revision !== job.revision ||
          post.approved_version_id !== job.versionId ||
          (post.status !== 'scheduled' && post.status !== 'publishing')
        ) {
          throw new RecheckFailure(
            'cancelled',
            'stale_revision',
            'The post changed after it was scheduled',
          );
        }
        const account = await tx.socialAccount.findFirst({
          where: { organizationId: org, id: job.socialAccountId },
        });
        if (!account || account.status === 'disconnected') {
          throw new RecheckFailure(
            'failed',
            'account_disconnected',
            'The account was disconnected',
          );
        }
        if (account.status !== 'connected') {
          throw new RecheckFailure(
            'failed',
            'reauthorization_required',
            'The account must be reauthorized',
          );
        }
        if (account.brandId !== job.brandId || post.brand_id !== job.brandId) {
          throw new RecheckFailure(
            'failed',
            'brand_assignment_changed',
            'The account is no longer assigned to the brand of the post',
          );
        }
        if (
          !isCapabilityAvailable(account.provider as ProviderId, account.accountType, 'publish')
        ) {
          throw new RecheckFailure(
            'failed',
            'capability_not_verified',
            'Publishing is not verified for this provider and account type',
          );
        }
        const adapter = config.adapters.get(account.provider as ProviderId);
        if (!adapter) {
          throw new RecheckFailure(
            'failed',
            'provider_not_configured',
            'The provider is not configured on this worker',
          );
        }
        const grants = await tx.$queryRaw<MemberGrantRow[]>`
          SELECT "user_id"::text, "grant_id"::text, "scope_type", "scope_id"::text, "role_key", "role_name", "is_system", "permission_keys"
            FROM plan_publishing_member_grants(${org}::uuid, ${job.scheduledByMembershipId}::uuid)`;
        if (!mayStillPublish(org, job.scheduledByMembershipId, grants)) {
          throw new RecheckFailure(
            'failed',
            'scheduler_not_authorized',
            'The member who scheduled the post may no longer publish it',
          );
        }
        const variant = await this.payloadOf(tx, job);
        if (!variant) {
          throw new RecheckFailure(
            'failed',
            'target_not_in_version',
            'The account is not a channel of the version',
          );
        }
        const media = await this.mediaRefs(tx, org, variant.media);

        // ---- claim ----
        await tx.publishingJob.update({
          where: { organizationId_id: { organizationId: org, id: jobId } },
          data: {
            status: 'running',
            claimToken,
            claimedAt: now,
            runAt: null,
            attemptCount: { increment: 1 },
          },
        });
        const claimed = await tx.publishingJob.findFirstOrThrow({
          where: { organizationId: org, id: jobId },
        });
        await this.event(tx, { ...claimed, status: job.status }, 'claimed', 'running', null);
        if (post.status === 'scheduled') {
          await tx.$executeRaw`SELECT plan_content_system_transition(${org}::uuid, ${job.postId}::uuid, 'publishing', ${job.revision}::int, ${this.correlation(jobId)})`;
        }
        return {
          job: claimed,
          accountType: account.accountType,
          scopes: account.scopes,
          adapter,
          text: variant.copy,
          media,
        };
      } catch (e) {
        if (!(e instanceof RecheckFailure)) throw e;
        await this.apply(
          tx,
          job,
          {
            status: e.status,
            runAt: null,
            code: e.code,
            message: e.message,
            event: 'recheck_failed',
          },
          now,
        );
        rechecked = true;
        return null;
      }
    });
    if (!claim) return rechecked;

    // ---- send (no transaction open) ----
    let result: PublishResult | { kind: 'error'; message: string; code: string };
    try {
      result = await publishIdempotent(
        {
          store: this.attempts(org),
          tokens: this.tokens(org),
          adapter: claim.adapter,
          ...(this.deps.retryPolicy ? { policy: this.deps.retryPolicy } : {}),
        },
        {
          accountId: claim.job.socialAccountId,
          accountType: claim.accountType,
          scopes: claim.scopes,
        },
        { idempotencyKey: claim.job.idempotencyKey, text: claim.text, media: claim.media },
      );
    } catch (e) {
      if (e instanceof IdempotencyKeyReuseError) {
        // The key is spent for other content. When its send provably created nothing (retryable), close the ledger row
        // as failed: no later run can claim it any more, and a publisher's Retry may then mint a fresh key safely.
        await this.closeConflictingAttempt(org, claim.job).catch((err: unknown) =>
          this.deps.logger.warn('could not close the conflicting attempt', {
            organizationId: org,
            jobId,
            error: describeError(err),
          }),
        );
        result = { kind: 'error', code: 'idempotency_conflict', message: e.message };
      } else {
        result = { kind: 'error', code: 'worker_error', message: describeError(e) };
      }
    }

    // ---- finish (fenced on our claim) ----
    await this.tenantTx(org, async (tx) => {
      const locked = await this.lockJob(tx, org, jobId);
      if (!locked) return;
      const { job, now } = locked;
      if (job.status !== 'running' || job.claimToken !== claimToken) {
        this.deps.logger.warn('publishing outcome superseded (the job was recovered meanwhile)', {
          organizationId: org,
          jobId,
          outcome: result.kind,
        });
        return;
      }
      const errorsInARow = result.kind === 'error' ? await this.workerErrorsInARow(tx, job) : 0;
      await this.apply(tx, job, this.changeFromPublish(result, now, errorsInARow), now);
    });
    return true;
  }

  /** A retryable (nothing sent) ledger row whose key now conflicts becomes `failed` (fenced: only from retryable). */
  private async closeConflictingAttempt(org: string, job: JobRow): Promise<void> {
    try {
      await this.attempts(org).update(
        job.socialAccountId,
        job.idempotencyKey,
        { status: 'failed', lastErrorCode: 'idempotency_conflict' },
        { status: 'retryable' },
      );
    } catch (e) {
      // in flight / uncertain / published: the row keeps guarding the key (retry() reconciles first)
      if (!(e instanceof AttemptSupersededError)) throw e;
    }
  }

  /**
   * Consecutive worker-side errors of the job since its last change of course (a Retry, a send outcome, a lookup):
   * the newest events are walked back, `claimed` events are skipped, and only `retry_scheduled` with an error code of
   * ours counts. Lifetime run counts (transient, rate-limit runs) never cap a job.
   */
  private async workerErrorsInARow(tx: Tx, job: JobRow): Promise<number> {
    const events = await tx.publishingJobEvent.findMany({
      where: { organizationId: job.organizationId, jobId: job.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MAX_WORKER_ERROR_RUNS * 2 + 2,
      select: { kind: true, code: true },
    });
    let n = 0;
    for (const e of events) {
      if (e.kind === 'claimed') continue;
      if (e.kind === 'retry_scheduled' && e.code !== null && WORKER_ERROR_CODES.has(e.code)) {
        n += 1;
        continue;
      }
      break;
    }
    return n;
  }

  private changeFromPublish(
    r: PublishResult | { kind: 'error'; message: string; code: string },
    now: Date,
    /** Worker-side errors in a row BEFORE this one. */
    errorsInARow: number,
  ): JobChange {
    switch (r.kind) {
      case 'published':
        return {
          status: 'published',
          runAt: null,
          code: r.record.lastErrorCode ?? null,
          ...(r.record.providerPostId ? { providerPostId: r.record.providerPostId } : {}),
          ...(r.record.providerUrl ? { providerUrl: r.record.providerUrl } : {}),
          published: true,
          event: 'published',
        };
      case 'pending':
        return {
          status: 'pending_provider',
          runAt: new Date(now.getTime() + lookupDelayMs(1)),
          code: null,
          resetReconcile: true,
          event: 'pending',
        };
      case 'retry':
        return {
          status: 'retry_wait',
          runAt: r.retryAfter,
          code: r.record.lastErrorCode ?? 'transient_failure',
          event: 'retry_scheduled',
        };
      case 'failed':
        return {
          status: 'failed',
          runAt: null,
          code: r.record.lastErrorCode ?? 'failed',
          event: 'failed',
        };
      case 'reconciliation_required':
        return {
          status: 'reconciliation_required',
          runAt: new Date(now.getTime() + lookupDelayMs(1)),
          code: r.record.lastErrorCode ?? 'uncertain_result',
          resetReconcile: true,
          event: 'reconciliation_required',
        };
      case 'in_flight_elsewhere':
        // another sender holds this key (live lease): look again once that send must have ended
        return {
          status: 'retry_wait',
          runAt: new Date(now.getTime() + 60_000),
          code: 'in_flight_elsewhere',
          event: 'retry_scheduled',
        };
      case 'reauthorization_required':
        return {
          status: 'failed',
          runAt: null,
          code: r.record.lastErrorCode === 'revoked' ? 'revoked' : 'reauthorization_required',
          message:
            'The provider access was revoked or expired: reauthorize the account, then retry',
          event: 'failed',
        };
      case 'disconnected':
        return { status: 'failed', runAt: null, code: 'account_disconnected', event: 'failed' };
      case 'superseded':
        return { ...this.changeFromAttempt(r.record, now), event: 'superseded' };
      case 'error':
        if (r.code === 'idempotency_conflict') {
          // the key was used for a different payload: running it again can never succeed. Terminal: the publisher is
          // alerted; a retry is decided against the attempt ledger (the earlier send may have gone out).
          return {
            status: 'failed',
            runAt: null,
            code: r.code,
            message: 'The content sent under this job no longer matches its earlier send',
            event: 'failed',
          };
        }
        if (errorsInARow + 1 >= MAX_WORKER_ERROR_RUNS) {
          // a fault that keeps recurring is surfaced instead of looping; the ledger still guards a retry
          return {
            status: 'failed',
            runAt: null,
            code: r.code,
            message: r.message,
            event: 'failed',
          };
        }
        // a fault on our side (database, configuration): the attempt ledger keeps the truth; look again later
        return {
          status: 'retry_wait',
          runAt: new Date(now.getTime() + 60_000),
          code: r.code,
          message: r.message,
          event: 'retry_scheduled',
        };
    }
  }

  /** The job state that matches what the attempt ledger holds (recovery, superseded sends, lookups). */
  private changeFromAttempt(rec: AttemptRecord, now: Date): Omit<JobChange, 'event'> {
    switch (rec.status) {
      case 'published':
        return {
          status: 'published',
          runAt: null,
          code: rec.lastErrorCode ?? null,
          ...(rec.providerPostId ? { providerPostId: rec.providerPostId } : {}),
          ...(rec.providerUrl ? { providerUrl: rec.providerUrl } : {}),
          published: true,
        };
      case 'pending':
        return {
          status: 'pending_provider',
          runAt: new Date(now.getTime() + lookupDelayMs(1)),
          code: null,
          resetReconcile: true,
        };
      case 'retryable':
        return {
          status: 'retry_wait',
          runAt: rec.retryAfter && rec.retryAfter > now ? rec.retryAfter : now,
          code: rec.lastErrorCode ?? null,
        };
      case 'failed':
        return { status: 'failed', runAt: null, code: rec.lastErrorCode ?? 'failed' };
      case 'reconciliation_required':
        return {
          status: 'reconciliation_required',
          runAt: new Date(now.getTime() + lookupDelayMs(1)),
          code: rec.lastErrorCode ?? 'uncertain_result',
          resetReconcile: true,
        };
      case 'in_flight':
        return {
          status: 'retry_wait',
          runAt: new Date(now.getTime() + 60_000),
          code: 'in_flight_elsewhere',
        };
    }
  }

  // ---- provider lookup ----------------------------------------------------------------------------------

  /** A provider lookup for an uncertain send or a status poll of an async provider job. */
  async reconcileJob(org: string, jobId: string): Promise<boolean> {
    type Claim = { job: JobRow; adapter: ProviderAdapter | undefined; text: string | undefined };
    const claim = await this.tenantTx(org, async (tx): Promise<Claim | null> => {
      const locked = await this.lockJob(tx, org, jobId);
      if (!locked) return null;
      const { job, now } = locked;
      if (
        (job.status !== 'reconciliation_required' && job.status !== 'pending_provider') ||
        !job.runAt ||
        job.runAt > now
      ) {
        return null;
      }
      // reserve the lookup: other workers skip it until this guard passes
      await tx.publishingJob.update({
        where: { organizationId_id: { organizationId: org, id: jobId } },
        data: { runAt: new Date(now.getTime() + 120_000), reconcileCount: { increment: 1 } },
      });
      const reserved = await tx.publishingJob.findFirstOrThrow({
        where: { organizationId: org, id: jobId },
      });
      const variant = await this.payloadOf(tx, job);
      return {
        job: reserved,
        adapter: this.deps.config.adapters.get(job.provider as ProviderId),
        text: variant?.copy,
      };
    });
    if (!claim) return false;

    let result: ReconcileResult;
    if (!claim.adapter) {
      result = { kind: 'still_unknown' } as ReconcileResult;
    } else {
      try {
        result = await reconcileAttempt(
          { store: this.attempts(org), tokens: this.tokens(org), adapter: claim.adapter },
          claim.job.socialAccountId,
          claim.job.idempotencyKey,
          // the exact text that was sent (also an empty caption): lets Instagram / Threads link the real media id
          { text: claim.text ?? '' },
        );
      } catch (e) {
        this.deps.logger.warn('provider lookup failed', {
          organizationId: org,
          jobId,
          error: describeError(e),
        });
        result = { kind: 'still_unknown' } as ReconcileResult;
      }
    }

    await this.tenantTx(org, async (tx) => {
      const locked = await this.lockJob(tx, org, jobId);
      if (!locked) return;
      const { job, now } = locked;
      // fenced: same waiting state and the lookup we reserved (a person may have resolved it meanwhile)
      if (job.status !== claim.job.status || job.reconcileCount !== claim.job.reconcileCount)
        return;
      await this.apply(tx, job, this.changeFromLookup(result, job, now), now);
    });
    return true;
  }

  private changeFromLookup(r: ReconcileResult, job: JobRow, now: Date): JobChange {
    const n = job.reconcileCount;
    switch (r.kind) {
      case 'published':
        return { ...this.changeFromAttempt(r.record, now), event: 'reconciled' };
      case 'pending':
        if (n >= MAX_PENDING_POLLS) {
          return {
            status: 'reconciliation_required',
            runAt: null,
            code: 'provider_job_unfinished',
            message: 'The provider job did not finish; check the account and resolve it',
            event: 'reconciliation_required',
          };
        }
        return {
          status: 'pending_provider',
          runAt: new Date(now.getTime() + lookupDelayMs(n + 1)),
          code: null,
          event: 'pending',
        };
      case 'safe_to_resend':
        // the provider positively has nothing for this key: a resend (same key) is safe; the run rechecks everything
        return {
          status: 'retry_wait',
          runAt: now,
          code: 'reconciled_not_found',
          event: 'reconciled',
        };
      case 'not_applicable':
        return r.record
          ? { ...this.changeFromAttempt(r.record, now), event: 'reconciled' }
          : // no send was ever claimed for this key: nothing can have been published
            { status: 'retry_wait', runAt: now, code: 'nothing_sent', event: 'reconciled' };
      case 'still_unknown':
        return {
          status: job.status as JobStatus,
          runAt: n < MAX_AUTO_LOOKUPS ? new Date(now.getTime() + lookupDelayMs(n + 1)) : null,
          code: job.lastErrorCode,
          message:
            n < MAX_AUTO_LOOKUPS
              ? 'The provider could not confirm the result yet'
              : 'Automatic lookups exhausted: resolve it manually',
          event: 'lookup_inconclusive',
        };
    }
  }

  // ---- crash after claim ------------------------------------------------------------------------------

  /** Recovers a job whose worker died after claiming it, from the attempt ledger. */
  async recoverStuck(org: string, jobId: string): Promise<boolean> {
    const { stuckAfterSeconds } = this.deps.config;
    const job = await this.tenantTx(org, (tx) =>
      tx.publishingJob.findFirst({ where: { organizationId: org, id: jobId, status: 'running' } }),
    );
    if (!job) return false;
    // the ledger first moves an unfinished send past its (shorter) lease to reconciliation, never back to retryable
    const store = this.attempts(org);
    await store.expireLease(
      job.socialAccountId,
      job.idempotencyKey,
      new Date(),
      stuckAfterSeconds * 1000 - 30_000,
    );
    const rec = await store.get(job.socialAccountId, job.idempotencyKey);

    return this.tenantTx(org, async (tx) => {
      const locked = await this.lockJob(tx, org, jobId);
      if (!locked) return false;
      const { job: current, now } = locked;
      const stuck =
        current.status === 'running' &&
        current.claimToken === job.claimToken &&
        !!current.claimedAt &&
        now.getTime() - current.claimedAt.getTime() > stuckAfterSeconds * 1000;
      if (!stuck) return false;
      const change: Omit<JobChange, 'event'> = rec
        ? this.changeFromAttempt(rec, now)
        : // the worker died before it claimed a send: nothing went out
          { status: 'retry_wait', runAt: now, code: 'worker_lost_before_send' };
      await this.apply(
        tx,
        current,
        {
          ...change,
          message: 'Recovered after the worker stopped during the job',
          event: 'stuck_recovered',
        },
        now,
      );
      return true;
    });
  }
}
