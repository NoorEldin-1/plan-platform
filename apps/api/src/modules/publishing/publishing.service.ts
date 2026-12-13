import { randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import {
  OPEN_JOB_STATUSES,
  PENDING_JOB_STATUSES,
  isCapabilityAvailable,
  jobIdempotencyKey,
  sanitizeMessage,
  type JobEventKind,
  type JobStatus,
  type ProviderId,
} from '@plan/social-connectors';
import { DB } from '../../database/database.module.js';
import { BrandsService } from '../brands/brands.service.js';
import { PostsService, type ContentSnapshot, type ContentStatus } from '../content/index.js';
import { hashSnapshot } from '../content/content.snapshot.js';
import { CONTENT_APPROVAL_RESOURCE } from '../content/approvals/index.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { conflict, notFound, staleVersion, unprocessable } from '../organizations/errors.js';
import { SocialPublishService } from '../social-accounts/social-publish.service.js';
import type {
  AnalyticsQuery,
  CancelBody,
  CreateScheduleBody,
  JobActionBody,
  JobListQuery,
  RescheduleBody,
  ResolveJobBody,
  ScheduleListQuery,
} from './publishing.schemas.js';
import { offsetLabel, resolveLocalTime, type ResolvedTime } from './schedule-time.js';

/** How long a manual resolution holds a job before the worker's lookups resume (a crash between its steps). */
export const RESOLVE_LEASE_MS = 10 * 60_000;

/** Stable machine-readable codes of the publishing API (part of the contract). */
export const PUBLISHING_ERROR = {
  VERSION_STALE: 'CONTENT_VERSION_STALE',
  NOT_SCHEDULABLE: 'PUBLISHING_POST_NOT_SCHEDULABLE',
  TIME_NONEXISTENT: 'SCHEDULE_TIME_NONEXISTENT',
  TIME_AMBIGUOUS: 'SCHEDULE_TIME_AMBIGUOUS',
  TIME_INVALID: 'SCHEDULE_TIME_INVALID',
  TIME_IN_PAST: 'SCHEDULE_TIME_IN_PAST',
  TARGET_NOT_IN_VERSION: 'PUBLISHING_TARGET_NOT_IN_VERSION',
  TARGET_NOT_READY: 'PUBLISHING_TARGET_NOT_READY',
  DUPLICATE_TARGET: 'PUBLISHING_DUPLICATE_TARGET',
  ALREADY_PUBLISHED: 'PUBLISHING_ALREADY_PUBLISHED',
  SCHEDULE_NOT_ACTIVE: 'PUBLISHING_SCHEDULE_NOT_ACTIVE',
  NOTHING_PENDING: 'PUBLISHING_NOTHING_PENDING',
  JOB_STATE: 'PUBLISHING_JOB_STATE',
  RECONCILE_FIRST: 'PUBLISHING_RECONCILE_FIRST',
  VERSION_NOT_APPROVED: 'PUBLISHING_VERSION_NOT_APPROVED',
} as const;

/** How far in the past a requested time may lie (the minute being picked). */
const PAST_TOLERANCE_MS = 60_000;

type JobRow = Awaited<ReturnType<Tx['publishingJob']['findFirstOrThrow']>>;
type ScheduleRow = Awaited<ReturnType<Tx['publishingSchedule']['findFirstOrThrow']>>;
type EventRow = Awaited<ReturnType<Tx['publishingJobEvent']['findFirstOrThrow']>>;

export interface JobActions {
  canCancel: boolean;
  canRetry: boolean;
  canResolve: boolean;
  canLookup: boolean;
}

export interface JobDto {
  id: string;
  scheduleId: string;
  postId: string;
  brandId: string;
  revision: number;
  versionId: string;
  socialAccountId: string;
  provider: string;
  status: JobStatus;
  runAt: string | null;
  attemptCount: number;
  reconcileCount: number;
  providerPostId: string | null;
  providerUrl: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  publishedAt: string | null;
  finishedAt: string | null;
  /** The target is the in-repo test double: the result is simulated, nothing reaches a real network. */
  testMode: boolean;
  actions: JobActions;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface JobEventDto {
  id: string;
  kind: string;
  attemptNo: number;
  fromStatus: string | null;
  toStatus: string | null;
  code: string | null;
  message: string | null;
  actorMembershipId: string | null;
  at: string;
}

export interface JobDetailDto extends JobDto {
  events: JobEventDto[];
  /** The idempotent send ledger for this job's current key (task 3.4), when a send was attempted. */
  attempt: {
    status: string;
    attemptCount: number;
    providerPostId: string | null;
    providerJobId: string | null;
    lastErrorCode: string | null;
  } | null;
}

export interface ScheduleDto {
  id: string;
  postId: string;
  brandId: string;
  revision: number;
  versionId: string;
  scheduledAt: string;
  timeZone: string;
  localTime: string;
  utcOffset: string;
  status: 'active' | 'cancelled' | 'invalidated';
  testMode: boolean;
  createdByMembershipId: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  version: number;
  /** What this caller may do with the schedule now (the same rule the cancel and reschedule calls enforce). */
  actions: { canReschedule: boolean; canCancel: boolean };
  jobs: JobDto[];
}

/**
 * Scheduling and the publishing queue (task 3.6). The worker (apps/worker/src/publishing) runs the jobs; this service
 * creates, cancels, reschedules, retries and resolves them.
 *
 * Locking: every write locks the POST row first, then touches its jobs (same order as the worker), so a material
 * edit, a cancel, a reschedule and a worker claim of the same post are serialized and never deadlock.
 */
export interface AnalyticsDto {
  groupBy: 'content' | 'platform' | 'brand' | 'campaign' | 'account';
  total: number;
  items: {
    key: string;
    /** Null for "no campaign" (empty key) or a row the viewer cannot name. */
    label: string | null;
    published: number;
    failed: number;
    /** Published jobs whose provider post could not be linked (no metrics possible). */
    metricsLinkPending: number;
    lastPublishedAt: string | null;
    metrics: Record<string, number>;
  }[];
}

@Injectable()
export class PublishingService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly posts: PostsService,
    private readonly brands: BrandsService,
    private readonly publisher: SocialPublishService,
  ) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private canSchedule(actor: Actor): boolean {
    return can(actor.principal, 'social.schedule', orgResource(actor.organizationId));
  }
  private canPublish(actor: Actor): boolean {
    return can(actor.principal, 'social.publish', orgResource(actor.organizationId));
  }

  // ---- mapping ----------------------------------------------------------------------------------------

  private toJob(actor: Actor, j: JobRow): JobDto {
    const status = j.status as JobStatus;
    const schedule = this.canSchedule(actor);
    const publish = this.canPublish(actor);
    return {
      id: j.id,
      scheduleId: j.scheduleId,
      postId: j.postId,
      brandId: j.brandId,
      revision: j.revision,
      versionId: j.versionId,
      socialAccountId: j.socialAccountId,
      provider: j.provider,
      status,
      runAt: j.runAt?.toISOString() ?? null,
      attemptCount: j.attemptCount,
      reconcileCount: j.reconcileCount,
      providerPostId: j.providerPostId,
      providerUrl: j.providerUrl,
      lastErrorCode: j.lastErrorCode,
      lastErrorMessage: j.lastErrorMessage,
      publishedAt: j.publishedAt?.toISOString() ?? null,
      finishedAt: j.finishedAt?.toISOString() ?? null,
      testMode: j.testMode,
      actions: {
        canCancel: schedule && PENDING_JOB_STATUSES.includes(status),
        canRetry: publish && status === 'failed',
        canResolve: publish && status === 'reconciliation_required',
        canLookup:
          publish && (status === 'reconciliation_required' || status === 'pending_provider'),
      },
      version: j.version,
      createdAt: j.createdAt.toISOString(),
      updatedAt: j.updatedAt.toISOString(),
    };
  }

  private toEvent(e: EventRow): JobEventDto {
    return {
      id: e.id,
      kind: e.kind,
      attemptNo: e.attemptNo,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      code: e.code,
      message: e.message,
      actorMembershipId: e.actorMembershipId,
      at: e.createdAt.toISOString(),
    };
  }

  private toSchedule(actor: Actor, s: ScheduleRow, jobs: JobRow[]): ScheduleDto {
    const mine = jobs.filter((j) => j.scheduleId === s.id);
    const changeable =
      this.canSchedule(actor) &&
      s.status === 'active' &&
      mine.some((j) => PENDING_JOB_STATUSES.includes(j.status as JobStatus));
    return {
      id: s.id,
      postId: s.postId,
      brandId: s.brandId,
      revision: s.revision,
      versionId: s.versionId,
      scheduledAt: s.scheduledAt.toISOString(),
      timeZone: s.timeZone,
      localTime: s.localTime,
      utcOffset: offsetLabel(s.utcOffsetMinutes),
      status: s.status as ScheduleDto['status'],
      testMode: s.testMode,
      createdByMembershipId: s.createdByMembershipId,
      cancelledAt: s.cancelledAt?.toISOString() ?? null,
      cancelReason: s.cancelReason,
      version: s.version,
      actions: { canReschedule: changeable, canCancel: changeable },
      jobs: mine.map((j) => this.toJob(actor, j)),
    };
  }

  // ---- shared steps -----------------------------------------------------------------------------------

  /** Locks the post (first lock of every write) after checking the actor may see its brand (404 otherwise). */
  private async lockPost(tx: Tx, actor: Actor, postId: string) {
    const post = await this.posts.loadReadable(tx, actor, postId);
    await tx.$queryRaw`SELECT id FROM content_posts WHERE organization_id = ${actor.organizationId}::uuid AND id = ${post.id}::uuid FOR UPDATE`;
    return tx.contentPost.findFirstOrThrow({
      where: { id: postId, organizationId: actor.organizationId },
    });
  }

  private async event(
    tx: Tx,
    actor: Actor | null,
    job: Pick<JobRow, 'id' | 'organizationId' | 'attemptCount'>,
    kind: JobEventKind,
    from: string | null,
    to: string | null,
    code?: string | null,
    message?: string | null,
  ): Promise<void> {
    await tx.publishingJobEvent.create({
      data: {
        organizationId: job.organizationId,
        jobId: job.id,
        kind,
        attemptNo: job.attemptCount,
        fromStatus: from,
        toStatus: to,
        code: code ?? null,
        message: sanitizeMessage(message),
        actorMembershipId: actor?.membershipId ?? null,
      },
    });
  }

  /** Derives the post status from its jobs (database function; moves through the publisher state machine). */
  private async settle(tx: Tx, actor: Actor, postId: string): Promise<void> {
    await tx.$executeRaw`SELECT plan_publishing_settle_post(${actor.organizationId}::uuid, ${postId}::uuid, ${actor.correlationId ?? null}::text)`;
  }

  private resolveTime(
    localTime: string,
    timeZone: string,
    disambiguation?: 'earlier' | 'later',
  ): ResolvedTime {
    const r = resolveLocalTime(localTime, timeZone, disambiguation);
    switch (r.kind) {
      case 'ok':
        if (r.utc.getTime() < Date.now() - PAST_TOLERANCE_MS) {
          throw unprocessable(
            PUBLISHING_ERROR.TIME_IN_PAST,
            'The publication time is in the past',
            {
              field: 'localTime',
            },
          );
        }
        return r;
      case 'nonexistent':
        throw unprocessable(
          PUBLISHING_ERROR.TIME_NONEXISTENT,
          `${localTime} does not exist in ${timeZone} (the clock skips it for daylight saving)`,
          { field: 'localTime', timeZone, nextValidLocalTime: r.nextValidLocalTime },
        );
      case 'ambiguous':
        throw unprocessable(
          PUBLISHING_ERROR.TIME_AMBIGUOUS,
          `${localTime} happens twice in ${timeZone}; choose the earlier or the later occurrence`,
          {
            field: 'disambiguation',
            timeZone,
            options: [
              {
                disambiguation: 'earlier',
                utc: r.earlier.utc.toISOString(),
                utcOffset: offsetLabel(r.earlier.offsetMinutes),
              },
              {
                disambiguation: 'later',
                utc: r.later.utc.toISOString(),
                utcOffset: offsetLabel(r.later.offsetMinutes),
              },
            ],
          },
        );
      case 'invalid':
        throw unprocessable(PUBLISHING_ERROR.TIME_INVALID, 'The publication time is not valid', {
          field: r.reason === 'zone' ? 'timeZone' : 'localTime',
          reason: r.reason,
        });
    }
  }

  private async visibleBrandFilter(tx: Tx, actor: Actor, brandId?: string) {
    const visible = await this.brands.visibleBrandIds(tx, actor);
    if (brandId) {
      if (visible !== 'all' && !visible.includes(brandId))
        return { brandId: { in: [] as string[] } };
      return { brandId };
    }
    return visible === 'all' ? {} : { brandId: { in: visible } };
  }

  private async loadJobLocked(tx: Tx, actor: Actor, jobId: string) {
    const peek = await tx.publishingJob.findFirst({
      where: { id: jobId, organizationId: actor.organizationId },
      select: { postId: true },
    });
    if (!peek) throw notFound('Publishing job');
    const post = await this.lockPost(tx, actor, peek.postId);
    const job = await tx.publishingJob.findFirstOrThrow({
      where: { id: jobId, organizationId: actor.organizationId },
    });
    return { post, job };
  }

  // ---- schedule ---------------------------------------------------------------------------------------

  /** Accounts with a published job for this post at any revision. */
  private async publishedAccountIds(tx: Tx, actor: Actor, postId: string): Promise<Set<string>> {
    const rows = await tx.publishingJob.findMany({
      where: { organizationId: actor.organizationId, postId, status: 'published' },
      select: { socialAccountId: true },
      distinct: ['socialAccountId'],
    });
    return new Set(rows.map((r) => r.socialAccountId));
  }

  /**
   * Schedules the approved version for its target accounts: one schedule, one job per account. The publisher confirms
   * the exact version and revision; every target must be a channel of that version, connected, assigned to the post's
   * brand and verified for publishing. A target that already has an unfinished job is a 409 (duplicate prevention).
   * Accounts that already published this post (any revision) are left out of the default targets and refused when
   * named, unless `republish` confirms it (409 PUBLISHING_ALREADY_PUBLISHED).
   */
  async schedule(actor: Actor, postId: string, body: CreateScheduleBody): Promise<ScheduleDto> {
    authorize(actor.principal, 'social.schedule', orgResource(actor.organizationId));
    try {
      return await this.run(actor, async (tx) => {
        const post = await this.lockPost(tx, actor, postId);
        const status = post.status as ContentStatus;
        if (status !== 'approved' && status !== 'scheduled') {
          throw conflict(PUBLISHING_ERROR.NOT_SCHEDULABLE, `A ${status} post cannot be scheduled`, {
            status,
          });
        }
        if (post.approvedVersionId !== body.versionId || post.revision !== body.expectedRevision) {
          throw conflict(
            PUBLISHING_ERROR.VERSION_STALE,
            'The post changed since this version was approved; reload and confirm the current version',
            { approvedVersionId: post.approvedVersionId, revision: post.revision },
          );
        }
        const brand = await this.brands.loadVisible(tx, actor, post.brandId);
        const zone = body.timeZone ?? brand.timezone;
        const at = this.resolveTime(body.localTime, zone, body.disambiguation);

        const version = await tx.contentVersion.findFirstOrThrow({
          where: { id: body.versionId, organizationId: actor.organizationId },
        });
        await this.assertApprovedThroughFlow(tx, actor, post.id, post.revision, version);
        const snapshot = version.snapshot as unknown as ContentSnapshot;
        const inVersion = new Set(snapshot.variants.map((v) => v.socialAccountId));
        // Accounts that already carry this post (any revision): a new revision after a partial failure must not post a
        // second time where it is already live, unless the publisher explicitly confirms publishing again.
        const published = await this.publishedAccountIds(tx, actor, postId);
        const republish = body.republish === true;
        let targets: string[];
        if (body.accountIds) {
          targets = [...new Set(body.accountIds)];
          const again = targets.filter((a) => published.has(a));
          if (again.length > 0 && !republish) {
            throw conflict(
              PUBLISHING_ERROR.ALREADY_PUBLISHED,
              'This post is already published on some of these accounts; confirm to publish it there again',
              { field: 'accountIds', accountIds: again },
            );
          }
        } else {
          targets = [...inVersion].filter((a) => republish || !published.has(a));
          if (targets.length === 0 && inVersion.size > 0) {
            throw conflict(
              PUBLISHING_ERROR.ALREADY_PUBLISHED,
              'This post is already published on every account of this version; confirm to publish it again',
              { field: 'accountIds', accountIds: [...inVersion] },
            );
          }
        }
        const outside = targets.filter((a) => !inVersion.has(a));
        if (targets.length === 0 || outside.length > 0) {
          throw unprocessable(
            PUBLISHING_ERROR.TARGET_NOT_IN_VERSION,
            'Every target must be a channel of the approved version',
            { field: 'accountIds', accountIds: outside },
          );
        }
        const accounts = await tx.socialAccount.findMany({
          where: { organizationId: actor.organizationId, id: { in: targets } },
        });
        const problems: { accountId: string; reason: string }[] = [];
        for (const id of targets) {
          const a = accounts.find((x) => x.id === id);
          if (!a) problems.push({ accountId: id, reason: 'not_found' });
          else if (a.status !== 'connected') problems.push({ accountId: id, reason: a.status });
          else if (a.brandId !== post.brandId)
            problems.push({ accountId: id, reason: 'brand_mismatch' });
          else if (!isCapabilityAvailable(a.provider as ProviderId, a.accountType, 'publish'))
            problems.push({ accountId: id, reason: 'capability_not_verified' });
        }
        if (problems.length > 0) {
          throw unprocessable(
            PUBLISHING_ERROR.TARGET_NOT_READY,
            'Some target accounts cannot publish this post',
            { field: 'accountIds', problems },
          );
        }

        const testMode = accounts.some((a) => a.testMode);
        const schedule = await tx.publishingSchedule.create({
          data: {
            organizationId: actor.organizationId,
            postId,
            brandId: post.brandId,
            revision: post.revision,
            versionId: body.versionId,
            scheduledAt: at.utc,
            timeZone: zone,
            localTime: body.localTime,
            utcOffsetMinutes: at.offsetMinutes,
            testMode,
            createdByMembershipId: actor.membershipId,
          },
        });
        const jobs: JobRow[] = [];
        for (const a of accounts) {
          const jobId = randomUUID();
          const job = await tx.publishingJob.create({
            data: {
              id: jobId,
              organizationId: actor.organizationId,
              scheduleId: schedule.id,
              postId,
              brandId: post.brandId,
              revision: post.revision,
              versionId: body.versionId,
              socialAccountId: a.id,
              provider: a.provider,
              runAt: at.utc,
              idempotencyKey: jobIdempotencyKey(jobId, 0),
              testMode: a.testMode,
              scheduledByMembershipId: actor.membershipId,
            },
          });
          await this.event(tx, actor, job, 'scheduled', null, 'scheduled');
          jobs.push(job);
        }
        if (status === 'approved') {
          await this.posts.engineTransition(tx, actor, postId, 'scheduled', 'publisher', {
            revision: post.revision,
          });
        }
        await recordChange(tx, actor, {
          operation: 'publishing.schedule.create',
          resourceType: 'publishing_schedule',
          resourceId: schedule.id,
          summary: {
            postId,
            revision: post.revision,
            versionId: body.versionId,
            scheduledAt: at.utc.toISOString(),
            timeZone: zone,
            localTime: body.localTime,
            accounts: accounts.map((a) => a.id),
            testMode,
          },
          eventType: 'publishing.schedule.created',
        });
        return this.toSchedule(actor, schedule, jobs);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw conflict(
          PUBLISHING_ERROR.DUPLICATE_TARGET,
          'A target account already has an unfinished job for this post',
        );
      }
      throw e;
    }
  }

  // ---- read -------------------------------------------------------------------------------------------

  async listJobs(actor: Actor, q: JobListQuery): Promise<{ items: JobDto[]; total: number }> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const where: Prisma.PublishingJobWhereInput = {
        organizationId: actor.organizationId,
        ...(await this.visibleBrandFilter(tx, actor, q.brandId)),
        ...(q.status ? { status: q.status } : {}),
        ...(q.attention ? { status: { in: ['failed', 'reconciliation_required'] } } : {}),
        ...(q.postId ? { postId: q.postId } : {}),
        ...(q.accountId ? { socialAccountId: q.accountId } : {}),
        ...(q.scheduleId ? { scheduleId: q.scheduleId } : {}),
        ...(q.runFrom ? { runAt: { gte: new Date(q.runFrom) } } : {}),
      };
      const [rows, total] = await Promise.all([
        tx.publishingJob.findMany({
          where,
          orderBy:
            q.order === 'run_at'
              ? [{ runAt: 'asc' }, { id: 'asc' }]
              : [{ updatedAt: 'desc' }, { id: 'asc' }],
          take: q.limit,
          skip: q.offset,
        }),
        tx.publishingJob.count({ where }),
      ]);
      return { items: rows.map((r) => this.toJob(actor, r)), total };
    });
  }

  /**
   * Results grouped by content item, platform, brand, campaign or account. Counts come from every published and
   * failed job and the metric values are the latest stored reading of each (account, provider post, metric), summed
   * per group - all in SQL, paged by group, so nothing is capped silently. Hidden brands are left out.
   */
  async analytics(actor: Actor, q: AnalyticsQuery): Promise<AnalyticsDto> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const visible = await this.brands.visibleBrandIds(tx, actor);
      const org = actor.organizationId;
      const sql = Prisma.sql;
      const filters = [
        visible === 'all' ? sql`` : sql`AND j.brand_id = ANY(${visible}::uuid[])`,
        q.brandId ? sql`AND j.brand_id = ${q.brandId}::uuid` : sql``,
        q.provider ? sql`AND j.provider = ${q.provider}` : sql``,
        q.campaignId ? sql`AND p.campaign_id = ${q.campaignId}::uuid` : sql``,
      ];
      const keyExpr = {
        content: sql`j.post_id::text`,
        platform: sql`j.provider`,
        brand: sql`j.brand_id::text`,
        campaign: sql`COALESCE(p.campaign_id::text, '')`,
        account: sql`j.social_account_id::text`,
      }[q.groupBy];
      const jobs = sql`
        jobs AS (
          SELECT ${keyExpr} AS gkey, j.status, j.social_account_id, j.provider_post_id, j.published_at
            FROM publishing_jobs j
            JOIN content_posts p ON p.organization_id = j.organization_id AND p.id = j.post_id
           WHERE j.organization_id = ${org}::uuid AND j.status IN ('published', 'failed') ${Prisma.join(filters, ' ')}
        )`;
      const groups = await tx.$queryRaw<
        {
          gkey: string;
          published: bigint;
          failed: bigint;
          link_pending: bigint;
          last_published: Date | null;
        }[]
      >(sql`
        WITH ${jobs}
        SELECT gkey,
               count(*) FILTER (WHERE status = 'published') AS published,
               count(*) FILTER (WHERE status = 'failed') AS failed,
               count(*) FILTER (WHERE status = 'published' AND provider_post_id IS NULL) AS link_pending,
               max(published_at) AS last_published
          FROM jobs GROUP BY gkey
         ORDER BY count(*) FILTER (WHERE status = 'published') DESC, gkey
         LIMIT ${q.limit} OFFSET ${q.offset}`);
      // counted on its own, so the total is right even when the page asked for lies past the last group
      const [{ total } = { total: 0n }] = await tx.$queryRaw<{ total: bigint }[]>(
        sql`WITH ${jobs} SELECT count(DISTINCT gkey) AS total FROM jobs`,
      );
      const keys = groups.map((g) => g.gkey);
      const sums = keys.length
        ? await tx.$queryRaw<{ gkey: string; metric: string; value: number }[]>(sql`
            WITH ${jobs},
            latest AS (
              SELECT DISTINCT ON (m.social_account_id, m.provider_post_id, m.metric)
                     m.social_account_id, m.provider_post_id, m.metric, m.value
                FROM social_metrics m
               WHERE m.organization_id = ${org}::uuid
                 AND (m.social_account_id, m.provider_post_id) IN (
                       SELECT social_account_id, provider_post_id FROM jobs
                        WHERE status = 'published' AND provider_post_id IS NOT NULL AND gkey = ANY(${keys}::text[]))
               ORDER BY m.social_account_id, m.provider_post_id, m.metric, m.snapshot_at DESC
            )
            SELECT jobs.gkey, latest.metric, sum(latest.value) AS value
              FROM jobs
              JOIN latest ON latest.social_account_id = jobs.social_account_id
                         AND latest.provider_post_id = jobs.provider_post_id
             WHERE jobs.status = 'published' AND jobs.gkey = ANY(${keys}::text[])
             GROUP BY jobs.gkey, latest.metric`)
        : [];
      const ids = keys.filter((k) => k !== '');
      const labels = new Map<string, string>();
      if (q.groupBy === 'platform') ids.forEach((k) => labels.set(k, k));
      else if (ids.length) {
        const where = { organizationId: org, id: { in: ids } };
        if (q.groupBy === 'brand')
          (await tx.brand.findMany({ where, select: { id: true, name: true } })).forEach((r) =>
            labels.set(r.id, r.name),
          );
        else if (q.groupBy === 'campaign')
          (await tx.campaign.findMany({ where, select: { id: true, name: true } })).forEach((r) =>
            labels.set(r.id, r.name),
          );
        else if (q.groupBy === 'content')
          (await tx.contentPost.findMany({ where, select: { id: true, title: true } })).forEach(
            (r) => labels.set(r.id, r.title),
          );
        else
          (
            await tx.socialAccount.findMany({ where, select: { id: true, displayName: true } })
          ).forEach((r) => labels.set(r.id, r.displayName));
      }
      const metrics = new Map<string, Record<string, number>>();
      for (const r of sums) {
        const m = metrics.get(r.gkey) ?? {};
        m[r.metric] = Number(r.value);
        metrics.set(r.gkey, m);
      }
      return {
        groupBy: q.groupBy,
        total: Number(total),
        items: groups.map((g) => ({
          key: g.gkey,
          label: g.gkey === '' ? null : (labels.get(g.gkey) ?? null),
          published: Number(g.published),
          failed: Number(g.failed),
          metricsLinkPending: Number(g.link_pending),
          lastPublishedAt: g.last_published?.toISOString() ?? null,
          metrics: metrics.get(g.gkey) ?? {},
        })),
      };
    });
  }

  async getJob(actor: Actor, jobId: string): Promise<JobDetailDto> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const job = await tx.publishingJob.findFirst({
        where: { id: jobId, organizationId: actor.organizationId },
      });
      if (!job) throw notFound('Publishing job');
      const visible = await this.brands.visibleBrandIds(tx, actor);
      if (visible !== 'all' && !visible.includes(job.brandId)) throw notFound('Publishing job');
      const [events, attempt] = await Promise.all([
        tx.publishingJobEvent.findMany({
          where: { organizationId: actor.organizationId, jobId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: 500,
        }),
        tx.socialPublishAttempt.findFirst({
          where: {
            organizationId: actor.organizationId,
            socialAccountId: job.socialAccountId,
            idempotencyKey: job.idempotencyKey,
          },
        }),
      ]);
      return {
        ...this.toJob(actor, job),
        events: events.map((e) => this.toEvent(e)),
        attempt: attempt
          ? {
              status: attempt.status,
              attemptCount: attempt.attemptCount,
              providerPostId: attempt.providerPostId,
              providerJobId: attempt.providerJobId,
              lastErrorCode: attempt.lastErrorCode,
            }
          : null,
      };
    });
  }

  async listSchedules(actor: Actor, q: ScheduleListQuery): Promise<{ items: ScheduleDto[] }> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const rows = await tx.publishingSchedule.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(await this.visibleBrandFilter(tx, actor, q.brandId)),
          ...(q.postId ? { postId: q.postId } : {}),
          ...(q.status ? { status: q.status } : {}),
          ...(q.from || q.to
            ? {
                scheduledAt: {
                  ...(q.from ? { gte: new Date(q.from) } : {}),
                  ...(q.to ? { lt: new Date(q.to) } : {}),
                },
              }
            : {}),
        },
        orderBy: [{ scheduledAt: 'asc' }, { id: 'asc' }],
        take: q.limit,
      });
      const jobs = rows.length
        ? await tx.publishingJob.findMany({
            where: {
              organizationId: actor.organizationId,
              scheduleId: { in: rows.map((r) => r.id) },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          })
        : [];
      return { items: rows.map((s) => this.toSchedule(actor, s, jobs)) };
    });
  }

  async getSchedule(actor: Actor, id: string): Promise<ScheduleDto> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const s = await tx.publishingSchedule.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!s) throw notFound('Schedule');
      const visible = await this.brands.visibleBrandIds(tx, actor);
      if (visible !== 'all' && !visible.includes(s.brandId)) throw notFound('Schedule');
      const jobs = await tx.publishingJob.findMany({
        where: { organizationId: actor.organizationId, scheduleId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return this.toSchedule(actor, s, jobs);
    });
  }

  private async loadScheduleLocked(tx: Tx, actor: Actor, id: string, expectedVersion: number) {
    const peek = await tx.publishingSchedule.findFirst({
      where: { id, organizationId: actor.organizationId },
      select: { postId: true },
    });
    if (!peek) throw notFound('Schedule');
    const post = await this.lockPost(tx, actor, peek.postId);
    const schedule = await tx.publishingSchedule.findFirstOrThrow({
      where: { id, organizationId: actor.organizationId },
    });
    if (schedule.version !== expectedVersion) throw staleVersion('Schedule');
    if (schedule.status !== 'active') {
      throw conflict(PUBLISHING_ERROR.SCHEDULE_NOT_ACTIVE, `The schedule is ${schedule.status}`, {
        status: schedule.status,
      });
    }
    return { post, schedule };
  }

  // ---- cancel / reschedule ----------------------------------------------------------------------------

  /**
   * Cancels the schedule's PENDING jobs (scheduled, retry_wait). A job that already started sending (running,
   * pending_provider, reconciliation_required) or finished is left as it is and reported, so the state shown is the
   * true one; an uncertain send goes through reconciliation, never a silent cancel.
   */
  async cancelSchedule(
    actor: Actor,
    id: string,
    body: CancelBody,
  ): Promise<ScheduleDto & { notCancelled: { jobId: string; status: JobStatus }[] }> {
    authorize(actor.principal, 'social.schedule', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const { post } = await this.loadScheduleLocked(tx, actor, id, body.expectedVersion);
      const jobs = await tx.publishingJob.findMany({
        where: { organizationId: actor.organizationId, scheduleId: id },
      });
      const cancelled = await this.cancelJobs(
        tx,
        actor,
        jobs.filter((j) => PENDING_JOB_STATUSES.includes(j.status as JobStatus)),
        'cancelled_by_publisher',
        body.reason,
      );
      const updated = await tx.publishingSchedule.update({
        where: { organizationId_id: { organizationId: actor.organizationId, id } },
        data: {
          status: 'cancelled',
          cancelledAt: new Date(),
          cancelledByMembershipId: actor.membershipId,
          cancelReason: body.reason ?? null,
        },
      });
      await this.settle(tx, actor, post.id);
      await recordChange(tx, actor, {
        operation: 'publishing.schedule.cancel',
        resourceType: 'publishing_schedule',
        resourceId: id,
        summary: { postId: post.id, cancelledJobs: cancelled, reason: body.reason ?? null },
        eventType: 'publishing.schedule.cancelled',
      });
      const after = await tx.publishingJob.findMany({
        where: { organizationId: actor.organizationId, scheduleId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return {
        ...this.toSchedule(actor, updated, after),
        notCancelled: after
          .filter((j) => OPEN_JOB_STATUSES.includes(j.status as JobStatus))
          .map((j) => ({ jobId: j.id, status: j.status as JobStatus })),
      };
    });
  }

  private async cancelJobs(
    tx: Tx,
    actor: Actor | null,
    jobs: JobRow[],
    code: string,
    reason?: string,
  ): Promise<string[]> {
    const done: string[] = [];
    for (const j of jobs) {
      // conditional on the status read under the post lock: nothing can have claimed it in between
      const res = await tx.publishingJob.updateMany({
        where: {
          organizationId: j.organizationId,
          id: j.id,
          status: { in: [...PENDING_JOB_STATUSES] },
        },
        data: {
          status: 'cancelled',
          runAt: null,
          lastErrorCode: code,
          lastErrorMessage: sanitizeMessage(reason),
          finishedAt: new Date(),
        },
      });
      if (res.count === 1) {
        await this.event(tx, actor, j, 'cancelled', j.status, 'cancelled', code, reason);
        done.push(j.id);
      }
    }
    return done;
  }

  async cancelJob(actor: Actor, jobId: string, body: JobActionBody): Promise<JobDto> {
    authorize(actor.principal, 'social.schedule', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const { post, job } = await this.loadJobLocked(tx, actor, jobId);
      if (job.version !== body.expectedVersion) throw staleVersion('Publishing job');
      if (!PENDING_JOB_STATUSES.includes(job.status as JobStatus)) {
        throw conflict(PUBLISHING_ERROR.JOB_STATE, `A ${job.status} job cannot be cancelled`, {
          status: job.status,
        });
      }
      await this.cancelJobs(tx, actor, [job], 'cancelled_by_publisher');
      await this.settle(tx, actor, post.id);
      await recordChange(tx, actor, {
        operation: 'publishing.job.cancel',
        resourceType: 'publishing_job',
        resourceId: jobId,
        summary: { postId: post.id, accountId: job.socialAccountId },
      });
      return this.toJob(
        actor,
        await tx.publishingJob.findFirstOrThrow({
          where: { id: jobId, organizationId: actor.organizationId },
        }),
      );
    });
  }

  /** Moves the schedule and its PENDING jobs to a new time. Jobs already sending are not touched (and reported). */
  async reschedule(actor: Actor, id: string, body: RescheduleBody): Promise<ScheduleDto> {
    authorize(actor.principal, 'social.schedule', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const { post, schedule } = await this.loadScheduleLocked(tx, actor, id, body.expectedVersion);
      if (post.revision !== schedule.revision) {
        throw conflict(PUBLISHING_ERROR.VERSION_STALE, 'The post changed since it was scheduled');
      }
      const zone = body.timeZone ?? schedule.timeZone;
      const at = this.resolveTime(body.localTime, zone, body.disambiguation);
      const jobs = await tx.publishingJob.findMany({
        where: {
          organizationId: actor.organizationId,
          scheduleId: id,
          status: { in: [...PENDING_JOB_STATUSES] },
        },
      });
      if (jobs.length === 0) {
        throw conflict(
          PUBLISHING_ERROR.NOTHING_PENDING,
          'No job of this schedule is still waiting; sending already started or finished',
        );
      }
      for (const j of jobs) {
        await tx.publishingJob.updateMany({
          where: {
            organizationId: j.organizationId,
            id: j.id,
            status: { in: [...PENDING_JOB_STATUSES] },
          },
          data: { status: 'scheduled', runAt: at.utc },
        });
        await this.event(
          tx,
          actor,
          j,
          'rescheduled',
          j.status,
          'scheduled',
          null,
          at.utc.toISOString(),
        );
      }
      const updated = await tx.publishingSchedule.update({
        where: { organizationId_id: { organizationId: actor.organizationId, id } },
        data: {
          scheduledAt: at.utc,
          timeZone: zone,
          localTime: body.localTime,
          utcOffsetMinutes: at.offsetMinutes,
        },
      });
      await recordChange(tx, actor, {
        operation: 'publishing.schedule.reschedule',
        resourceType: 'publishing_schedule',
        resourceId: id,
        summary: {
          postId: post.id,
          from: schedule.scheduledAt.toISOString(),
          to: at.utc.toISOString(),
          timeZone: zone,
          localTime: body.localTime,
          jobs: jobs.map((j) => j.id),
        },
        eventType: 'publishing.schedule.rescheduled',
      });
      const after = await tx.publishingJob.findMany({
        where: { organizationId: actor.organizationId, scheduleId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return this.toSchedule(actor, updated, after);
    });
  }

  // ---- recovery ---------------------------------------------------------------------------------------

  /**
   * Re-arms a failed job. The attempt ledger of the current key decides how:
   *  - the provider definitively refused the last send: a NEW key (fresh generation);
   *  - no send was claimed yet, or the last one is retryable (nothing went out): the SAME key again (the ledger dedupes
   *    a late send of a stalled worker under it);
   *  - the last send may have gone out (in flight, uncertain, pending) or did go out: no resend at all. The job moves
   *    to Reconciliation Required so the worker looks the key up first, and the call answers 409
   *    `PUBLISHING_RECONCILE_FIRST` (a resend under a new key could post twice).
   * The post must still be at the job's revision; a failed post goes back to scheduled.
   */
  async retry(actor: Actor, jobId: string, body: JobActionBody): Promise<JobDto> {
    authorize(actor.principal, 'social.publish', orgResource(actor.organizationId));
    const out = await this.run(actor, async (tx): Promise<JobDto | { reconcile: string }> => {
      const { post, job } = await this.loadJobLocked(tx, actor, jobId);
      if (job.version !== body.expectedVersion) throw staleVersion('Publishing job');
      if (job.status !== 'failed') {
        throw conflict(PUBLISHING_ERROR.JOB_STATE, `A ${job.status} job cannot be retried`, {
          status: job.status,
        });
      }
      if (post.revision !== job.revision || !post.approvedVersionId) {
        throw conflict(
          PUBLISHING_ERROR.VERSION_STALE,
          'The post changed since this job was scheduled; schedule the new approved version instead',
        );
      }
      const status = post.status as ContentStatus;
      if (!['failed', 'scheduled', 'publishing'].includes(status)) {
        throw conflict(PUBLISHING_ERROR.NOT_SCHEDULABLE, `A ${status} post cannot be retried`, {
          status,
        });
      }
      const account = await tx.socialAccount.findFirst({
        where: { organizationId: actor.organizationId, id: job.socialAccountId },
      });
      if (!account || account.status !== 'connected') {
        throw conflict(
          'SOCIAL_ACCOUNT_NOT_CONNECTED',
          'Reconnect or reauthorize the account first',
          {
            accountStatus: account?.status ?? null,
          },
        );
      }
      const attempt = await tx.socialPublishAttempt.findFirst({
        where: {
          organizationId: actor.organizationId,
          socialAccountId: job.socialAccountId,
          idempotencyKey: job.idempotencyKey,
        },
        select: { status: true },
      });
      const dbNow = await this.dbNow(tx);
      if (attempt && attempt.status !== 'failed' && attempt.status !== 'retryable') {
        // the provider may hold (or holds) a post for this key: look it up, never resend under a new key
        await tx.publishingJob.update({
          where: { organizationId_id: { organizationId: actor.organizationId, id: jobId } },
          data: {
            status: 'reconciliation_required',
            runAt: dbNow,
            finishedAt: null,
            claimToken: null,
            claimedAt: null,
            reconcileCount: 0,
            lastErrorCode: 'reconcile_before_retry',
            lastErrorMessage: 'The last send may have reached the provider: it is looked up first',
          },
        });
        await this.event(
          tx,
          actor,
          job,
          'reconciliation_required',
          'failed',
          'reconciliation_required',
          'reconcile_before_retry',
        );
        if (status === 'failed') {
          await this.posts.engineTransition(tx, actor, post.id, 'scheduled', 'publisher', {
            revision: post.revision,
          });
        }
        await recordChange(tx, actor, {
          operation: 'publishing.job.retry',
          resourceType: 'publishing_job',
          resourceId: jobId,
          summary: {
            postId: post.id,
            accountId: job.socialAccountId,
            attempt: attempt.status,
            outcome: 'reconcile_first',
          },
        });
        return { reconcile: attempt.status };
      }
      // A fresh key ONLY when the provider definitively refused the last send. With no ledger row the same key is kept:
      // a worker that stalled after its claim may still send under it, and the ledger dedupes that key, never two.
      const fresh = attempt?.status === 'failed';
      const generation = fresh ? job.retryGeneration + 1 : job.retryGeneration;
      await tx.publishingJob.update({
        where: { organizationId_id: { organizationId: actor.organizationId, id: jobId } },
        data: {
          status: 'scheduled',
          runAt: dbNow,
          retryGeneration: generation,
          idempotencyKey: jobIdempotencyKey(jobId, generation),
          lastErrorCode: null,
          lastErrorMessage: null,
          finishedAt: null,
          claimToken: null,
          claimedAt: null,
        },
      });
      await this.event(tx, actor, job, 'retried', 'failed', 'scheduled');
      if (status === 'failed') {
        await this.posts.engineTransition(tx, actor, post.id, 'scheduled', 'publisher', {
          revision: post.revision,
        });
      }
      await recordChange(tx, actor, {
        operation: 'publishing.job.retry',
        resourceType: 'publishing_job',
        resourceId: jobId,
        summary: {
          postId: post.id,
          accountId: job.socialAccountId,
          previousError: job.lastErrorCode,
          newKey: fresh,
        },
      });
      return this.toJob(
        actor,
        await tx.publishingJob.findFirstOrThrow({
          where: { id: jobId, organizationId: actor.organizationId },
        }),
      );
    });
    if ('reconcile' in out) {
      throw conflict(
        PUBLISHING_ERROR.RECONCILE_FIRST,
        'The last send may have reached the provider; it is being looked up before any retry',
        { attemptStatus: out.reconcile, status: 'reconciliation_required' },
      );
    }
    return out;
  }

  /**
   * Only a version the content approval flow approved may be published: an `approved` request of the approval engine
   * for this post at this revision that froze exactly this version (id and content hash), and the version's bytes are
   * still the ones it froze (the snapshot re-hashes to its stored hash).
   */
  private async assertApprovedThroughFlow(
    tx: Tx,
    actor: Actor,
    postId: string,
    revision: number,
    version: { id: string; revision: number; contentHash: string; snapshot: unknown },
  ): Promise<void> {
    const requests = await tx.approvalRequest.findMany({
      where: {
        organizationId: actor.organizationId,
        resourceType: CONTENT_APPROVAL_RESOURCE,
        resourceId: postId,
        resourceRevision: revision,
        status: 'approved',
      },
      select: { data: true },
    });
    const approved = requests.some((r) => {
      const d = (r.data ?? {}) as { versionId?: unknown; contentHash?: unknown };
      return d.versionId === version.id && d.contentHash === version.contentHash;
    });
    const intact =
      version.revision === revision &&
      hashSnapshot(version.snapshot as unknown as ContentSnapshot) === version.contentHash;
    if (!approved || !intact) {
      throw conflict(
        PUBLISHING_ERROR.VERSION_NOT_APPROVED,
        'Only a version approved through the content approval flow can be scheduled',
        { versionId: version.id, revision },
      );
    }
  }

  /** The database clock: every run time is compared with `now()` in SQL, so it is also set from it. */
  private async dbNow(tx: Tx): Promise<Date> {
    const [row] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS "now"`;
    return row?.now ?? new Date();
  }

  /** Asks the worker for a provider lookup now (an uncertain or async send). */
  async lookup(actor: Actor, jobId: string, body: JobActionBody): Promise<JobDto> {
    authorize(actor.principal, 'social.publish', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const { job } = await this.loadJobLocked(tx, actor, jobId);
      if (job.version !== body.expectedVersion) throw staleVersion('Publishing job');
      if (job.status !== 'reconciliation_required' && job.status !== 'pending_provider') {
        throw conflict(PUBLISHING_ERROR.JOB_STATE, `A ${job.status} job has nothing to look up`, {
          status: job.status,
        });
      }
      const updated = await tx.publishingJob.update({
        where: { organizationId_id: { organizationId: actor.organizationId, id: jobId } },
        data: { runAt: await this.dbNow(tx) },
      });
      await recordChange(tx, actor, {
        operation: 'publishing.job.lookup',
        resourceType: 'publishing_job',
        resourceId: jobId,
        summary: { postId: job.postId },
      });
      return this.toJob(actor, updated);
    });
  }

  /**
   * Authorized manual resolution of an uncertain send, when the provider cannot confirm it. `published` records the
   * provider id the person verified; `not_published` makes a resend safe (same idempotency key) when the post is still
   * at the job's revision, and cancels the job otherwise. Audited with who decided.
   */
  async resolve(actor: Actor, jobId: string, body: ResolveJobBody): Promise<JobDto> {
    authorize(actor.principal, 'social.publish', orgResource(actor.organizationId));
    // 1. under the post lock: the person decided on THIS version of the job; reserve the decision. Bumping the lookup
    //    counter fences out a worker lookup in flight (its finish compares the counter). run_at moves a lease ahead
    //    instead of NULL: should this process die before step 3, the worker's lookup resumes once the lease passes.
    const reserved = await this.run(actor, async (tx) => {
      const { job } = await this.loadJobLocked(tx, actor, jobId);
      if (job.version !== body.expectedVersion) throw staleVersion('Publishing job');
      if (job.status !== 'reconciliation_required') {
        throw conflict(
          PUBLISHING_ERROR.JOB_STATE,
          `A ${job.status} job is not awaiting reconciliation`,
          { status: job.status },
        );
      }
      const dbNow = await this.dbNow(tx);
      return tx.publishingJob.update({
        where: { organizationId_id: { organizationId: actor.organizationId, id: jobId } },
        data: {
          runAt: new Date(dbNow.getTime() + RESOLVE_LEASE_MS),
          reconcileCount: { increment: 1 },
        },
      });
    });
    // 2. the attempt ledger, fenced on reconciliation_required: when a lookup changed it since the person looked, the
    //    decision is refused (409) and the worker maps what the ledger holds onto the job right away.
    try {
      await this.publisher.resolveManually(
        actor,
        reserved.socialAccountId,
        reserved.idempotencyKey,
        body.outcome === 'published'
          ? {
              outcome: 'published',
              providerPostId: body.providerPostId,
              ...(body.url ? { url: body.url } : {}),
            }
          : { outcome: 'not_published' },
      );
    } catch (e) {
      await this.run(actor, async (tx) => {
        await this.loadJobLocked(tx, actor, jobId);
        await tx.publishingJob.updateMany({
          where: {
            organizationId: actor.organizationId,
            id: jobId,
            status: 'reconciliation_required',
            reconcileCount: reserved.reconcileCount,
          },
          data: { runAt: await this.dbNow(tx) },
        });
      });
      if (e instanceof HttpException && e.getStatus() === 409) {
        throw conflict(
          PUBLISHING_ERROR.JOB_STATE,
          'The send record changed since it was read (a lookup settled it); reload the job',
          { status: 'reconciliation_required' },
        );
      }
      throw e;
    }
    // 3. the job, under the post lock, only if nothing moved since the reservation.
    return this.run(actor, async (tx) => {
      const { post, job } = await this.loadJobLocked(tx, actor, jobId);
      if (
        job.status !== 'reconciliation_required' ||
        job.reconcileCount !== reserved.reconcileCount
      ) {
        throw staleVersion('Publishing job');
      }
      const dbNow = await this.dbNow(tx);
      if (body.outcome === 'published') {
        await tx.publishingJob.update({
          where: { organizationId_id: { organizationId: actor.organizationId, id: jobId } },
          data: {
            status: 'published',
            runAt: null,
            providerPostId: body.providerPostId,
            providerUrl: body.url ?? null,
            publishedAt: dbNow,
            finishedAt: dbNow,
            lastErrorCode: 'manually_resolved',
            lastErrorMessage: sanitizeMessage(body.note),
          },
        });
        await this.event(
          tx,
          actor,
          job,
          'resolved',
          job.status,
          'published',
          'manually_resolved',
          body.note,
        );
      } else {
        const resend =
          post.revision === job.revision && ['scheduled', 'publishing'].includes(post.status);
        await tx.publishingJob.update({
          where: { organizationId_id: { organizationId: actor.organizationId, id: jobId } },
          data: resend
            ? {
                status: 'retry_wait',
                runAt: dbNow,
                lastErrorCode: 'manually_resolved_not_published',
                lastErrorMessage: sanitizeMessage(body.note),
              }
            : {
                status: 'cancelled',
                runAt: null,
                finishedAt: dbNow,
                lastErrorCode: 'stale_revision',
                lastErrorMessage: sanitizeMessage(body.note),
              },
        });
        await this.event(
          tx,
          actor,
          job,
          'resolved',
          job.status,
          resend ? 'retry_wait' : 'cancelled',
          'manually_resolved_not_published',
          body.note,
        );
      }
      await this.settle(tx, actor, post.id);
      await recordChange(tx, actor, {
        operation: 'publishing.job.resolve',
        resourceType: 'publishing_job',
        resourceId: jobId,
        summary: {
          postId: post.id,
          outcome: body.outcome,
          ...(body.outcome === 'published' ? { providerPostId: body.providerPostId } : {}),
        },
        eventType: 'publishing.job.resolved',
      });
      return this.toJob(
        actor,
        await tx.publishingJob.findFirstOrThrow({
          where: { id: jobId, organizationId: actor.organizationId },
        }),
      );
    });
  }

  // ---- content hooks ----------------------------------------------------------------------------------

  /**
   * A material edit (or the post being cancelled) invalidates every pending schedule of the post: runs in the editing
   * transaction, which already holds the post lock. Running / uncertain sends cannot exist here (the post would be
   * publishing, which locks editing).
   */
  async invalidateForPost(tx: Tx, actor: Actor, postId: string, code: string): Promise<void> {
    const jobs = await tx.publishingJob.findMany({
      where: {
        organizationId: actor.organizationId,
        postId,
        status: { in: [...PENDING_JOB_STATUSES] },
      },
    });
    await this.cancelJobs(tx, actor, jobs, code);
    await tx.publishingSchedule.updateMany({
      where: { organizationId: actor.organizationId, postId, status: 'active' },
      data: { status: 'invalidated', cancelledAt: new Date(), cancelReason: code },
    });
  }
}
