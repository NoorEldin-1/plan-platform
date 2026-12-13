import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import { orgResource } from '@plan/permissions';
import {
  IdempotencyKeyReuseError,
  TokenManager,
  isCapabilityAvailable,
  publishIdempotent,
  reconcileAttempt,
  resolveManually,
  type AttemptRecord,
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
import { attemptStore, type TenantCtx } from './social-accounts.tokens.js';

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
      store: attemptStore(this.db, ctx),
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
    sent?: { text?: string },
  ): Promise<ReconcileResult> {
    const d = await this.deps(ctx, accountId);
    return reconcileAttempt(
      { store: d.store, tokens: d.tokens, adapter: d.adapter },
      accountId,
      idempotencyKey,
      sent,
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
    const store = attemptStore(this.db, {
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
    return attemptStore(this.db, ctx).get(accountId, idempotencyKey);
  }
}
