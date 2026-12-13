import { randomUUID } from 'node:crypto';
import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import {
  CAPABILITY_MATRIX,
  AccountDisconnectedError,
  ProviderError,
  TargetSelectionError,
  ReauthorizationRequiredError,
  TokenManager,
  capabilitiesFor,
  codeChallengeS256,
  createCodeVerifier,
  createState,
  hashState,
  isCapabilityAvailable,
  openToken,
  sealToken,
  type AccountTypeCapabilities,
  type ProviderAdapter,
  type ProviderId,
} from '@plan/social-connectors';
import { BrandsService } from '../brands/brands.service.js';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { conflict, notFound, staleVersion, unprocessable } from '../organizations/errors.js';
import { SOCIAL_RUNTIME, type SocialRuntime } from './social-accounts.config.js';
import {
  accessAad,
  accountLock,
  refreshAad,
  verifierAad,
  type PgAccountLock,
  type TenantCtx,
} from './social-accounts.tokens.js';
import type {
  ConnectAccountBody,
  DisconnectAccountBody,
  ListAccountsQuery,
  ListMetricsQuery,
  OauthCallbackBody,
  ReauthorizeAccountBody,
  UpdateAccountBody,
} from './social-accounts.schemas.js';

export const SOCIAL_ERROR = {
  UNAVAILABLE: 'SOCIAL_UNAVAILABLE',
  CHECK_TOO_SOON: 'SOCIAL_CHECK_TOO_SOON',
  PROVIDER_NOT_AVAILABLE: 'SOCIAL_PROVIDER_NOT_AVAILABLE',
  INVALID_OAUTH_STATE: 'SOCIAL_INVALID_OAUTH_STATE',
  OAUTH_DENIED: 'SOCIAL_OAUTH_DENIED',
  OAUTH_EXCHANGE_FAILED: 'SOCIAL_OAUTH_EXCHANGE_FAILED',
  TARGET_SELECTION_REQUIRED: 'SOCIAL_TARGET_SELECTION_REQUIRED',
  ACCOUNT_TYPE_UNSUPPORTED: 'SOCIAL_ACCOUNT_TYPE_UNSUPPORTED',
  ACCOUNT_MISMATCH: 'SOCIAL_ACCOUNT_MISMATCH',
  TOO_MANY_PENDING: 'SOCIAL_TOO_MANY_PENDING',
  NOT_CONNECTED: 'SOCIAL_ACCOUNT_NOT_CONNECTED',
  CAPABILITY_NOT_VERIFIED: 'SOCIAL_CAPABILITY_NOT_VERIFIED',
} as const;

const MAX_PENDING_PER_USER = 10;

export interface SocialAccountDto {
  id: string;
  provider: ProviderId;
  accountType: string;
  displayName: string;
  handle: string | null;
  status: 'connected' | 'reauthorization_required' | 'disconnected';
  needsReauthorization: boolean;
  scopes: string[];
  /** True for the in-repo test double: results are simulated. */
  testMode: boolean;
  brandId: string | null;
  capabilities: AccountTypeCapabilities | null;
  connectedAt: string;
  disconnectedAt: string | null;
  lastErrorCode: string | null;
  /**
   * The newest publish attempt of this account failed with `target_selection_required`: the grant covers several
   * Pages, locations or boards and the provider cannot tell which one to publish to.
   */
  targetSelectionRequired: boolean;
  version: number;
}

export interface MetricReadingDto {
  socialAccountId: string;
  provider: string;
  providerPostId: string;
  metric: string;
  value: number;
  snapshotAt: string;
  windowStart: string | null;
  windowEnd: string | null;
}

export interface ProviderInfoDto {
  provider: ProviderId;
  testMode: boolean;
  /** An adapter is configured in this deployment (otherwise connecting is refused). */
  available: boolean;
  accountTypes: AccountTypeCapabilities[];
}

type AccountRow = Awaited<ReturnType<Tx['socialAccount']['findFirstOrThrow']>>;

/** Never includes token material: tokens exist only as encrypted columns and are read by the token store alone. */
export function toAccountDto(row: AccountRow, targetSelectionRequired = false): SocialAccountDto {
  const provider = row.provider as ProviderId;
  return {
    id: row.id,
    provider,
    accountType: row.accountType,
    displayName: row.displayName,
    handle: row.handle,
    status: row.status as SocialAccountDto['status'],
    needsReauthorization: row.status === 'reauthorization_required',
    scopes: row.scopes,
    testMode: row.testMode,
    brandId: row.brandId,
    capabilities: capabilitiesFor(provider, row.accountType) ?? null,
    connectedAt: row.connectedAt.toISOString(),
    disconnectedAt: row.disconnectedAt?.toISOString() ?? null,
    lastErrorCode: row.lastErrorCode,
    targetSelectionRequired,
    version: row.version,
  };
}

/**
 * Social accounts (task 3.4): OAuth connect with PKCE and a hashed single-use state bound to the initiating user,
 * encrypted tokens, reauthorization, disconnect. Accounts are organization-level resources: every operation is
 * checked against the organization scope. Publishing lives in {@link SocialPublishService}.
 */
@Injectable()
export class SocialAccountsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(SOCIAL_RUNTIME) private readonly runtime: SocialRuntime | null,
    private readonly brands: BrandsService,
  ) {}

  private requireRuntime(): SocialRuntime {
    if (!this.runtime) {
      throw new ServiceUnavailableException({
        code: SOCIAL_ERROR.UNAVAILABLE,
        message: 'Social accounts are not configured on this deployment',
      });
    }
    return this.runtime;
  }

  /** The adapter, or a clear refusal: a provider with no adapter (or an unverified connect) cannot be connected. */
  adapterFor(provider: ProviderId): ProviderAdapter {
    const adapter = this.requireRuntime().adapters.get(provider);
    if (!adapter) {
      throw unprocessable(
        SOCIAL_ERROR.PROVIDER_NOT_AVAILABLE,
        `Provider ${provider} is not available in this deployment`,
      );
    }
    return adapter;
  }

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>, timeoutMs?: number): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, {
      db: this.db,
      ...(timeoutMs ? { timeoutMs } : {}),
    });
  }

  lockFor(ctx: TenantCtx): PgAccountLock {
    return accountLock(this.db, ctx, this.requireRuntime().keyring);
  }

  // ---- read ---------------------------------------------------------------------------------------

  providers(actor: Actor): ProviderInfoDto[] {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    return CAPABILITY_MATRIX.map((p) => ({
      provider: p.provider,
      testMode: p.testMode,
      available: !!this.runtime?.adapters.has(p.provider),
      accountTypes: p.accountTypes,
    }));
  }

  async list(actor: Actor, q: ListAccountsQuery): Promise<{ items: SocialAccountDto[] }> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    const rows = await this.run(actor, (tx) =>
      tx.socialAccount.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(q.provider ? { provider: q.provider } : {}),
          ...(q.status ? { status: q.status } : {}),
          ...(q.brandId ? { brandId: q.brandId } : {}),
        },
        orderBy: [{ connectedAt: 'desc' }, { id: 'asc' }],
        take: 200,
      }),
    );
    const flagged = await this.targetSelectionFlags(
      actor,
      rows.map((r) => r.id),
    );
    return { items: rows.map((r) => toAccountDto(r, flagged.has(r.id))) };
  }

  /** Accounts whose NEWEST publish attempt failed because the grant covers more than one target. */
  private async targetSelectionFlags(actor: Actor, accountIds: string[]): Promise<Set<string>> {
    if (accountIds.length === 0) return new Set();
    const latest = await this.run(actor, (tx) =>
      tx.socialPublishAttempt.findMany({
        where: { organizationId: actor.organizationId, socialAccountId: { in: accountIds } },
        orderBy: [{ socialAccountId: 'asc' }, { updatedAt: 'desc' }, { id: 'desc' }],
        distinct: ['socialAccountId'],
        select: { socialAccountId: true, lastErrorCode: true },
      }),
    );
    return new Set(
      latest
        .filter((a) => a.lastErrorCode === 'target_selection_required')
        .map((a) => a.socialAccountId),
    );
  }

  /**
   * The latest reading (by snapshot time) of each metric of each post and account, chosen in SQL (DISTINCT ON), so a
   * post with thousands of snapshots never hides another post's values. Stored by the worker, at most one reading per
   * fetch window, so the latest one is at most one window old. A post without a provider id (`metrics_link_pending`)
   * has none. Paged by (post, metric); `hasMore` says whether the page was full.
   */
  async metrics(
    actor: Actor,
    q: ListMetricsQuery,
  ): Promise<{ items: MetricReadingDto[]; hasMore: boolean }> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    const account = q.accountId
      ? Prisma.sql`AND m.social_account_id = ${q.accountId}::uuid`
      : Prisma.empty;
    const posts = q.postIds
      ? Prisma.sql`AND m.provider_post_id = ANY(${q.postIds}::text[])`
      : Prisma.empty;
    const rows = await this.run(actor, async (tx) => {
      // the same rule as the analytics: readings of an account of a brand the caller cannot see are not returned
      const visible = await this.brands.visibleBrandIds(tx, actor);
      const brandRule =
        visible === 'all'
          ? Prisma.empty
          : Prisma.sql`AND m.social_account_id IN (SELECT a.id FROM social_accounts a WHERE a.organization_id = ${actor.organizationId}::uuid AND a.brand_id = ANY(${visible}::uuid[]))`;
      return tx.$queryRaw<
        {
          social_account_id: string;
          provider: string;
          provider_post_id: string;
          metric: string;
          value: number;
          snapshot_at: Date;
          window_start: Date | null;
          window_end: Date | null;
        }[]
      >(Prisma.sql`
        SELECT * FROM (
          SELECT DISTINCT ON (m.social_account_id, m.provider_post_id, m.metric)
                 m.social_account_id::text, m.provider, m.provider_post_id, m.metric, m.value,
                 m.snapshot_at, m.window_start, m.window_end
            FROM social_metrics m
           WHERE m.organization_id = ${actor.organizationId}::uuid ${account} ${posts} ${brandRule}
           ORDER BY m.social_account_id, m.provider_post_id, m.metric, m.snapshot_at DESC, m.id
        ) latest
         ORDER BY provider_post_id, metric, social_account_id
         LIMIT ${q.limit + 1} OFFSET ${q.offset}`);
    });
    const page = rows.slice(0, q.limit);
    return {
      hasMore: rows.length > q.limit,
      items: page.map((r) => ({
        socialAccountId: r.social_account_id,
        provider: r.provider,
        providerPostId: r.provider_post_id,
        metric: r.metric,
        value: r.value,
        snapshotAt: r.snapshot_at.toISOString(),
        windowStart: r.window_start?.toISOString() ?? null,
        windowEnd: r.window_end?.toISOString() ?? null,
      })),
    };
  }

  async get(actor: Actor, id: string): Promise<SocialAccountDto> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    const row = await this.run(actor, (tx) =>
      tx.socialAccount.findFirst({ where: { id, organizationId: actor.organizationId } }),
    );
    if (!row) throw notFound('Social account');
    return toAccountDto(row, (await this.targetSelectionFlags(actor, [row.id])).has(row.id));
  }

  // ---- connect / callback ---------------------------------------------------------------------------

  /** Step 1: creates the OAuth transaction and returns the provider's authorization URL. */
  async connect(
    actor: Actor,
    body: ConnectAccountBody,
  ): Promise<{
    authorizationUrl: string;
    transactionId: string;
    expiresAt: string;
    testMode: boolean;
  }> {
    authorize(actor.principal, 'social.connect_account', orgResource(actor.organizationId));
    return this.startOauth(actor, body.provider, body.brandId ?? null, undefined, body.loginHint);
  }

  async reauthorize(
    actor: Actor,
    id: string,
    body: ReauthorizeAccountBody,
  ): Promise<{
    authorizationUrl: string;
    transactionId: string;
    expiresAt: string;
    testMode: boolean;
  }> {
    authorize(actor.principal, 'social.connect_account', orgResource(actor.organizationId));
    const row = await this.run(actor, (tx) =>
      tx.socialAccount.findFirst({ where: { id, organizationId: actor.organizationId } }),
    );
    if (!row) throw notFound('Social account');
    return this.startOauth(actor, row.provider as ProviderId, row.brandId, row.id, body.loginHint);
  }

  private async startOauth(
    actor: Actor,
    provider: ProviderId,
    brandId: string | null,
    reauthorizeAccountId: string | undefined,
    loginHint: string | undefined,
  ) {
    const runtime = this.requireRuntime();
    const adapter = this.adapterFor(provider);
    if (loginHint && provider !== 'mock') {
      throw unprocessable('VALIDATION_FAILED', 'loginHint is only accepted by the test provider');
    }
    const state = createState();
    const verifier = createCodeVerifier();
    const txId = randomUUID();
    const expiresAt = new Date(Date.now() + runtime.oauthTtlMs);
    await this.run(actor, async (tx) => {
      await this.assertBrand(tx, actor, brandId);
      const pending = await tx.socialOauthTransaction.count({
        where: {
          organizationId: actor.organizationId,
          initiatedByUserId: actor.userId,
          consumedAt: null,
          expiresAt: { gt: new Date() },
        },
      });
      if (pending >= MAX_PENDING_PER_USER) {
        throw new HttpException(
          { code: SOCIAL_ERROR.TOO_MANY_PENDING, message: 'Too many unfinished connections' },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      // Housekeeping: expired transactions are of no use to anyone.
      await tx.socialOauthTransaction.deleteMany({
        where: {
          organizationId: actor.organizationId,
          expiresAt: { lt: new Date(Date.now() - 86_400_000) },
        },
      });
      await tx.socialOauthTransaction.create({
        data: {
          id: txId,
          organizationId: actor.organizationId,
          initiatedByUserId: actor.userId,
          initiatedByMembershipId: actor.membershipId,
          provider,
          stateHash: hashState(state),
          codeVerifierEnc: sealToken(
            runtime.keyring,
            verifier,
            verifierAad(actor.organizationId, txId),
          ),
          redirectUri: runtime.redirectUri,
          brandId,
          reauthorizeAccountId: reauthorizeAccountId ?? null,
          expiresAt,
        },
      });
      await recordChange(tx, actor, {
        operation: reauthorizeAccountId
          ? 'social_account.reauthorize_start'
          : 'social_account.connect_start',
        resourceType: 'social_account',
        resourceId: reauthorizeAccountId ?? null,
        summary: { provider, transactionId: txId },
      });
    });
    const authorizationUrl = adapter.buildAuthorizationUrl({
      redirectUri: runtime.redirectUri,
      state,
      codeChallenge: codeChallengeS256(verifier),
      scopes: [...adapter.defaultScopes],
      ...(loginHint ? { loginHint } : {}),
    });
    return {
      authorizationUrl,
      transactionId: txId,
      expiresAt: expiresAt.toISOString(),
      testMode: provider === 'mock',
    };
  }

  /**
   * Step 2: the web callback page posts what the provider returned. The state must belong to a live transaction of
   * THIS organization started by THIS user, and is consumed before anything else happens (single use, even when the
   * rest fails). Every state failure answers the same 400 so the endpoint is no oracle.
   */
  async callback(actor: Actor, body: OauthCallbackBody): Promise<SocialAccountDto> {
    authorize(actor.principal, 'social.connect_account', orgResource(actor.organizationId));
    const runtime = this.requireRuntime();
    const invalid = (): HttpException =>
      new HttpException(
        {
          code: SOCIAL_ERROR.INVALID_OAUTH_STATE,
          message: 'The authorization is invalid or expired',
        },
        HttpStatus.BAD_REQUEST,
      );

    const claimed = await this.run(actor, async (tx) => {
      const row = await tx.socialOauthTransaction.findFirst({
        where: { stateHash: hashState(body.state), organizationId: actor.organizationId },
      });
      if (
        !row ||
        row.initiatedByUserId !== actor.userId ||
        row.initiatedByMembershipId !== actor.membershipId ||
        row.expiresAt.getTime() <= Date.now()
      ) {
        return null;
      }
      const won = await tx.socialOauthTransaction.updateMany({
        where: { id: row.id, organizationId: actor.organizationId, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      return won.count === 1 ? row : null;
    });
    if (!claimed) throw invalid();

    if (body.error || !body.code) {
      throw unprocessable(SOCIAL_ERROR.OAUTH_DENIED, 'The provider did not grant access');
    }

    const provider = claimed.provider as ProviderId;
    const adapter = this.adapterFor(provider);
    const verifier = openToken(
      runtime.keyring,
      claimed.codeVerifierEnc,
      verifierAad(actor.organizationId, claimed.id),
    );

    let exchanged;
    try {
      exchanged = await adapter.exchangeCode({
        code: body.code,
        codeVerifier: verifier,
        redirectUri: claimed.redirectUri,
      });
    } catch (e) {
      if (e instanceof ProviderError && e.kind === 'transient') {
        throw new ServiceUnavailableException({
          code: SOCIAL_ERROR.OAUTH_EXCHANGE_FAILED,
          message: 'The provider could not be reached; start the connection again',
        });
      }
      if (e instanceof TargetSelectionError) {
        throw unprocessable(
          SOCIAL_ERROR.TARGET_SELECTION_REQUIRED,
          'The grant covers more than one Page, location or board; grant exactly one and connect again',
        );
      }
      // Never echo provider messages: they can carry request details.
      throw unprocessable(
        SOCIAL_ERROR.OAUTH_EXCHANGE_FAILED,
        'The provider rejected the authorization',
      );
    }
    const { tokens, identity } = exchanged;

    const caps = capabilitiesFor(provider, identity.accountType);
    if (!caps || !isCapabilityAvailable(provider, identity.accountType, 'connect')) {
      throw unprocessable(
        SOCIAL_ERROR.ACCOUNT_TYPE_UNSUPPORTED,
        `Account type ${identity.accountType} cannot be connected for ${provider}`,
      );
    }

    const persist = (): Promise<SocialAccountDto> =>
      this.run(actor, async (tx) => {
        // Two callbacks for the same provider account must not both create it.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:social-connect:${actor.organizationId}:${provider}:${identity.providerAccountId}`}, 0))`;
        if (claimed.reauthorizeAccountId) {
          const target = await tx.socialAccount.findFirst({
            where: { id: claimed.reauthorizeAccountId, organizationId: actor.organizationId },
          });
          if (!target || target.providerAccountId !== identity.providerAccountId) {
            throw conflict(
              SOCIAL_ERROR.ACCOUNT_MISMATCH,
              'The authorized account is not the account being reauthorized',
            );
          }
        }
        const existing = await tx.socialAccount.findFirst({
          where: {
            organizationId: actor.organizationId,
            provider,
            providerAccountId: identity.providerAccountId,
          },
        });
        const id = existing?.id ?? randomUUID();
        const sealedAccess = sealToken(
          runtime.keyring,
          tokens.accessToken,
          accessAad(actor.organizationId, id),
        );
        const sealedRefresh = tokens.refreshToken
          ? sealToken(runtime.keyring, tokens.refreshToken, refreshAad(actor.organizationId, id))
          : null;
        const common = {
          accountType: identity.accountType,
          displayName: identity.displayName,
          handle: identity.handle ?? null,
          status: 'connected',
          scopes: tokens.scopes,
          accessTokenEnc: sealedAccess,
          refreshTokenEnc: sealedRefresh,
          tokenExpiresAt: tokens.expiresAt ?? null,
          disconnectedAt: null,
          lastErrorCode: null,
        };
        const row = existing
          ? await tx.socialAccount.update({
              where: { id },
              data: {
                ...common,
                connectedByMembershipId: actor.membershipId,
                connectedAt: new Date(),
                ...(claimed.brandId ? { brandId: claimed.brandId } : {}),
              },
            })
          : await tx.socialAccount.create({
              data: {
                id,
                organizationId: actor.organizationId,
                provider,
                providerAccountId: identity.providerAccountId,
                testMode: provider === 'mock',
                brandId: claimed.brandId,
                connectedByMembershipId: actor.membershipId,
                ...common,
              },
            });
        await recordChange(tx, actor, {
          operation: existing ? 'social_account.reconnect' : 'social_account.connect',
          resourceType: 'social_account',
          resourceId: row.id,
          summary: {
            provider,
            accountType: row.accountType,
            scopes: tokens.scopes,
            testMode: row.testMode,
          },
          eventType: 'social_account.connected',
        });
        return toAccountDto(row);
      });
    // Reconnecting an existing account takes its lease, so a refresh of the OLD grant cannot overwrite the new tokens.
    const known = await this.run(actor, (tx) =>
      tx.socialAccount.findFirst({
        where: {
          organizationId: actor.organizationId,
          provider,
          providerAccountId: identity.providerAccountId,
        },
        select: { id: true },
      }),
    );
    return known
      ? this.lockFor({ organizationId: actor.organizationId, userId: actor.userId }).withLock(
          known.id,
          persist,
        )
      : persist();
  }

  // ---- update / disconnect ------------------------------------------------------------------------

  /**
   * A brand reference must name a brand of this organization (the foreign key would otherwise answer 500). Another
   * organization's brand answers exactly like a missing one: 404, never a distinct validation error.
   */
  private async assertBrand(tx: Tx, actor: Actor, brandId: string | null): Promise<void> {
    if (brandId === null) return;
    const brand = await tx.brand.findFirst({
      where: { id: brandId, organizationId: actor.organizationId },
      select: { id: true },
    });
    if (!brand) {
      throw notFound('Brand');
    }
  }

  /** Assigns (or clears) the brand; the brand must exist in this organization. */
  async update(actor: Actor, id: string, body: UpdateAccountBody): Promise<SocialAccountDto> {
    authorize(actor.principal, 'social.connect_account', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      // The account first: another organization's account is 404 whatever brand the body names.
      const exists = await tx.socialAccount.findFirst({
        where: { id, organizationId: actor.organizationId },
        select: { id: true },
      });
      if (!exists) throw notFound('Social account');
      await this.assertBrand(tx, actor, body.brandId);
      const res = await tx.socialAccount.updateMany({
        where: { id, organizationId: actor.organizationId, version: body.expectedVersion },
        data: { brandId: body.brandId },
      });
      const row = await tx.socialAccount.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!row) throw notFound('Social account');
      if (res.count === 0) throw staleVersion('Social account');
      await recordChange(tx, actor, {
        operation: 'social_account.update',
        resourceType: 'social_account',
        resourceId: id,
        summary: { brandId: body.brandId },
      });
      return toAccountDto(row);
    });
  }

  /**
   * Checks the connection through the real token path: forces a refresh under the per-account lock. A grant the
   * provider no longer honours marks the account `reauthorization_required` (persisted); a provider that cannot be
   * reached leaves it connected and answers 503. Returns the account as it is afterwards.
   */
  async check(actor: Actor, id: string): Promise<SocialAccountDto> {
    authorize(actor.principal, 'social.connect_account', orgResource(actor.organizationId));
    const runtime = this.requireRuntime();
    const ctx = { organizationId: actor.organizationId, userId: actor.userId };
    const row = await this.run(actor, (tx) =>
      tx.socialAccount.findFirst({ where: { id, organizationId: actor.organizationId } }),
    );
    if (!row) throw notFound('Social account');
    if (row.status === 'disconnected') {
      throw conflict(SOCIAL_ERROR.NOT_CONNECTED, 'The account is disconnected');
    }
    if (row.status === 'connected') {
      // every check forces a provider refresh: each is audited, and a check shortly after the previous one on the same account
      // is refused (best effort: check-then-insert, so two simultaneous clicks may both pass; the refresh itself is locked)
      const tooSoon = await this.run(actor, async (tx) => {
        if (runtime.checkCooldownMs > 0) {
          const last = await tx.auditLog.findFirst({
            where: {
              organizationId: actor.organizationId,
              operation: 'social_account.check',
              resourceId: id,
              createdAt: { gt: new Date(Date.now() - runtime.checkCooldownMs) },
            },
            select: { id: true },
          });
          if (last) return true;
        }
        await recordChange(tx, actor, {
          operation: 'social_account.check',
          resourceType: 'social_account',
          resourceId: id,
          summary: { provider: row.provider },
        });
        return false;
      });
      if (tooSoon) {
        throw new HttpException(
          {
            code: SOCIAL_ERROR.CHECK_TOO_SOON,
            message: 'This account was checked a moment ago; try again shortly',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      const adapter = runtime.adapters.get(row.provider as ProviderId);
      if (!adapter) {
        throw unprocessable(
          SOCIAL_ERROR.PROVIDER_NOT_AVAILABLE,
          `Provider ${row.provider} is not available in this deployment`,
        );
      }
      try {
        await new TokenManager({ lock: this.lockFor(ctx) }).getAccessToken(id, adapter, true);
      } catch (e) {
        if (e instanceof ReauthorizationRequiredError) {
          // already persisted by the token manager
        } else if (e instanceof AccountDisconnectedError) {
          throw conflict(SOCIAL_ERROR.NOT_CONNECTED, 'The account is disconnected');
        } else if (e instanceof ProviderError) {
          throw new ServiceUnavailableException({
            code: SOCIAL_ERROR.OAUTH_EXCHANGE_FAILED,
            message: 'The provider could not be reached; try again later',
          });
        } else {
          throw e;
        }
      }
    }
    return this.get(actor, id);
  }

  /**
   * Disconnect: stops new posts immediately (publishing refuses non-connected accounts), best-effort revokes at the
   * provider, and wipes the stored credentials. Idempotent.
   */
  async disconnect(
    actor: Actor,
    id: string,
    body: DisconnectAccountBody,
  ): Promise<SocialAccountDto> {
    authorize(actor.principal, 'social.connect_account', orgResource(actor.organizationId));
    const runtime = this.requireRuntime();
    const ctx = { organizationId: actor.organizationId, userId: actor.userId };
    const current = await this.run(actor, (tx) =>
      tx.socialAccount.findFirst({ where: { id, organizationId: actor.organizationId } }),
    );
    if (!current) throw notFound('Social account');
    if (current.status === 'disconnected') return toAccountDto(current);
    if (body.expectedVersion !== undefined && current.version !== body.expectedVersion) {
      throw staleVersion('Social account');
    }
    // The account lease keeps a refresh from interleaving; the provider revoke runs with no transaction open.
    return this.lockFor(ctx).withLock(id, async (store) => {
      const adapter = runtime.adapters.get(current.provider as ProviderId);
      const held = adapter ? await store.load().catch(() => undefined) : undefined;
      if (adapter && held) {
        // Both revokes run in PARALLEL: each is capped at MAX_PROVIDER_TIMEOUT_MS, so together they still end well
        // inside the account lease (sequential calls could take twice that). Local disconnect never depends on them.
        await Promise.allSettled(
          [held.accessToken, held.refreshToken]
            .filter((t): t is string => Boolean(t))
            .map((token) => adapter.revoke(token)),
        );
      }
      return this.run(actor, async (tx) => {
        const row = await tx.socialAccount.findFirst({
          where: { id, organizationId: actor.organizationId },
        });
        if (!row) throw notFound('Social account');
        if (row.status === 'disconnected') return toAccountDto(row);
        const updated = await tx.socialAccount.update({
          where: { id },
          data: {
            status: 'disconnected',
            accessTokenEnc: null,
            refreshTokenEnc: null,
            tokenExpiresAt: null,
            disconnectedAt: new Date(),
            lastErrorCode: null,
          },
        });
        await recordChange(tx, actor, {
          operation: 'social_account.disconnect',
          resourceType: 'social_account',
          resourceId: id,
          summary: { provider: row.provider, previousStatus: row.status },
          eventType: 'social_account.disconnected',
        });
        return toAccountDto(updated);
      });
    });
  }
}
