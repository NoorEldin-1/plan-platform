import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import {
  IdempotencyKeyReuseError,
  TokenManager,
  isCapabilityAvailable,
  publishIdempotent,
  reconcileAttempt,
  resolveManually,
  type AttemptPatch,
  type AttemptRecord,
  type AttemptStatus,
  type AttemptStore,
  type ProviderId,
  type PublishRequest,
  type PublishResult,
  type ReconcileResult,
} from '@plan/social-connectors';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { conflict, notFound, unprocessable } from '../organizations/errors.js';
import { SocialAccountsService, SOCIAL_ERROR } from './social-accounts.service.js';
import type { TenantCtx } from './social-accounts.tokens.js';

type AttemptRow = Awaited<ReturnType<Tx['socialPublishAttempt']['findFirstOrThrow']>>;

const toRecord = (r: AttemptRow): AttemptRecord => ({
  accountId: r.socialAccountId,
  idempotencyKey: r.idempotencyKey,
  payloadHash: r.payloadHash,
  status: r.status as AttemptStatus,
  attemptCount: r.attemptCount,
  ...(r.providerPostId ? { providerPostId: r.providerPostId } : {}),
  ...(r.providerJobId ? { providerJobId: r.providerJobId } : {}),
  ...(r.providerUrl ? { providerUrl: r.providerUrl } : {}),
  ...(r.retryAfter ? { retryAfter: r.retryAfter } : {}),
  ...(r.lastErrorCode ? { lastErrorCode: r.lastErrorCode } : {}),
  claimedAt: r.claimedAt,
});

/** The attempt ledger on PostgreSQL. Every call is its own short transaction: no lock is held across the provider call. */
class PgAttemptStore implements AttemptStore {
  constructor(
    private readonly db: PrismaClient,
    private readonly ctx: TenantCtx,
  ) {}

  private run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(this.ctx.organizationId, this.ctx.userId, fn, { db: this.db });
  }

  get(accountId: string, key: string): Promise<AttemptRecord | undefined> {
    return this.run(async (tx) => {
      const r = await tx.socialPublishAttempt.findFirst({
        where: {
          organizationId: this.ctx.organizationId,
          socialAccountId: accountId,
          idempotencyKey: key,
        },
      });
      return r ? toRecord(r) : undefined;
    });
  }

  claim(accountId: string, key: string, payloadHash: string, now: Date) {
    const org = this.ctx.organizationId;
    return this.run(async (tx) => {
      // Atomic create-or-reclaim: the unique (org, account, key) index decides who sends.
      const created = await tx.$executeRaw`
        INSERT INTO social_publish_attempts (organization_id, social_account_id, idempotency_key, payload_hash, status, attempt_count)
        VALUES (${org}::uuid, ${accountId}::uuid, ${key}, ${payloadHash}, 'in_flight', 1)
        ON CONFLICT (organization_id, social_account_id, idempotency_key) DO NOTHING`;
      if (created === 1) {
        const r = await tx.socialPublishAttempt.findFirstOrThrow({
          where: { organizationId: org, socialAccountId: accountId, idempotencyKey: key },
        });
        return { claimed: true, record: toRecord(r) };
      }
      const reclaimed = await tx.socialPublishAttempt.updateMany({
        where: {
          organizationId: org,
          socialAccountId: accountId,
          idempotencyKey: key,
          payloadHash,
          status: 'retryable',
          OR: [{ retryAfter: null }, { retryAfter: { lte: now } }],
        },
        data: { status: 'in_flight', attemptCount: { increment: 1 }, claimedAt: now },
      });
      const r = await tx.socialPublishAttempt.findFirstOrThrow({
        where: { organizationId: org, socialAccountId: accountId, idempotencyKey: key },
      });
      return { claimed: reclaimed.count === 1, record: toRecord(r) };
    });
  }

  expireLease(
    accountId: string,
    key: string,
    now: Date,
    leaseMs: number,
  ): Promise<AttemptRecord | undefined> {
    return this.run(async (tx) => {
      const where = {
        organizationId: this.ctx.organizationId,
        socialAccountId: accountId,
        idempotencyKey: key,
      };
      // One conditional UPDATE: only a claim older than the lease moves, and only to reconciliation (never retryable).
      const res = await tx.socialPublishAttempt.updateMany({
        where: {
          ...where,
          status: 'in_flight',
          claimedAt: { lt: new Date(now.getTime() - leaseMs) },
        },
        data: { status: 'reconciliation_required', lastErrorCode: 'lease_expired' },
      });
      if (res.count === 0) return undefined;
      return toRecord(await tx.socialPublishAttempt.findFirstOrThrow({ where }));
    });
  }

  update(accountId: string, key: string, patch: AttemptPatch): Promise<AttemptRecord> {
    return this.run(async (tx) => {
      const where = {
        organizationId: this.ctx.organizationId,
        socialAccountId: accountId,
        idempotencyKey: key,
      };
      await tx.socialPublishAttempt.updateMany({
        where,
        data: {
          status: patch.status,
          // Evidence fields are only ever overwritten with a value; a null never erases a stored provider id.
          ...(patch.providerPostId !== undefined ? { providerPostId: patch.providerPostId } : {}),
          ...(patch.providerJobId !== undefined ? { providerJobId: patch.providerJobId } : {}),
          ...(patch.providerUrl !== undefined ? { providerUrl: patch.providerUrl } : {}),
          retryAfter: patch.retryAfter ?? null,
          lastErrorCode: patch.lastErrorCode ?? null,
        },
      });
      return toRecord(await tx.socialPublishAttempt.findFirstOrThrow({ where }));
    });
  }
}

export interface PublishAccountInfo {
  accountId: string;
  provider: ProviderId;
}

/**
 * Idempotent publishing against a connected account (the building block of the publishing jobs task). Callers pass the
 * tenant context explicitly so a worker can use it with a system user. Authorization of WHO may publish belongs to the
 * caller (the job); this service guards the account: it must be connected and its capability verified.
 */
@Injectable()
export class SocialPublishService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly accounts: SocialAccountsService,
  ) {}

  private async deps(ctx: TenantCtx, accountId: string) {
    const row = await withTenant(
      ctx.organizationId,
      ctx.userId,
      (tx) =>
        tx.socialAccount.findFirst({
          where: { id: accountId, organizationId: ctx.organizationId },
        }),
      { db: this.db },
    );
    if (!row) throw notFound('Social account');
    const provider = row.provider as ProviderId;
    const adapter = this.accounts.adapterFor(provider);
    return {
      row,
      adapter,
      store: new PgAttemptStore(this.db, ctx),
      tokens: new TokenManager({ lock: this.accounts.lockFor(ctx) }),
    };
  }

  async publish(
    ctx: TenantCtx,
    accountId: string,
    request: PublishRequest,
  ): Promise<PublishResult> {
    const d = await this.deps(ctx, accountId);
    if (d.row.status === 'disconnected') {
      throw conflict(SOCIAL_ERROR.NOT_CONNECTED, 'The account is disconnected');
    }
    if (!isCapabilityAvailable(d.row.provider as ProviderId, d.row.accountType, 'publish')) {
      throw unprocessable(
        SOCIAL_ERROR.CAPABILITY_NOT_VERIFIED,
        'Publishing is not verified for this provider and account type',
      );
    }
    try {
      return await publishIdempotent(
        { store: d.store, tokens: d.tokens, adapter: d.adapter },
        { accountId, accountType: d.row.accountType, scopes: d.row.scopes },
        request,
      );
    } catch (e) {
      if (e instanceof IdempotencyKeyReuseError) {
        throw conflict('SOCIAL_IDEMPOTENCY_KEY_REUSED', e.message);
      }
      throw e;
    }
  }

  /** Provider lookup for an uncertain or pending attempt. Only a positive "not found" makes a resend safe. */
  async reconcile(
    ctx: TenantCtx,
    accountId: string,
    idempotencyKey: string,
  ): Promise<ReconcileResult> {
    const d = await this.deps(ctx, accountId);
    return reconcileAttempt(
      { store: d.store, tokens: d.tokens, adapter: d.adapter },
      accountId,
      idempotencyKey,
    );
  }

  /** Authorized manual resolution when the provider cannot confirm. Audited with who decided and what they said. */
  async resolveManually(
    actor: Actor,
    accountId: string,
    idempotencyKey: string,
    resolution:
      { outcome: 'published'; providerPostId: string; url?: string } | { outcome: 'not_published' },
  ): Promise<AttemptRecord> {
    authorize(actor.principal, 'social.publish', orgResource(actor.organizationId));
    const store = new PgAttemptStore(this.db, {
      organizationId: actor.organizationId,
      userId: actor.userId,
    });
    const res = await resolveManually(store, accountId, idempotencyKey, resolution);
    if (!res)
      throw conflict(
        'SOCIAL_NOT_AWAITING_RECONCILIATION',
        'The attempt is not awaiting reconciliation',
      );
    await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        await tx.socialPublishAttempt.updateMany({
          where: {
            organizationId: actor.organizationId,
            socialAccountId: accountId,
            idempotencyKey,
          },
          data: { resolvedByMembershipId: actor.membershipId },
        });
        await recordChange(tx, actor, {
          operation: 'social_publish.resolve_manually',
          resourceType: 'social_publish_attempt',
          resourceId: accountId,
          summary: { idempotencyKey, outcome: resolution.outcome },
        });
      },
      { db: this.db },
    );
    return res;
  }

  async getAttempt(
    ctx: TenantCtx,
    accountId: string,
    idempotencyKey: string,
  ): Promise<AttemptRecord | undefined> {
    return new PgAttemptStore(this.db, ctx).get(accountId, idempotencyKey);
  }
}
