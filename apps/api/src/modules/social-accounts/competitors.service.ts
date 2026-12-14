import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import {
  COMPETITOR_SUPPORT,
  competitorUnsupportedReason,
  providerSupportsCompetitors,
  type CapabilityState,
  type CompetitorReason,
  type ProviderId,
} from '@plan/social-connectors';
import { BrandsService } from '../brands/brands.service.js';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { conflict, notFound, staleVersion, unprocessable } from '../organizations/errors.js';
import type {
  ArchiveCompetitorBody,
  CreateCompetitorBody,
  ListCompetitorsQuery,
} from './competitors.schemas.js';

export const COMPETITOR_ERROR = {
  PROVIDER_UNSUPPORTED: 'COMPETITOR_PROVIDER_UNSUPPORTED',
  DUPLICATE: 'COMPETITOR_ALREADY_TRACKED',
} as const;

export interface CompetitorSnapshotDto {
  collectedAt: string;
  followers: number | null;
  mediaCount: number | null;
  avgLikes: number | null;
  avgComments: number | null;
  sampledPosts: number;
}

export interface CompetitorDto {
  id: string;
  brandId: string;
  provider: string;
  handle: string;
  displayName: string;
  status: 'active' | 'archived';
  lastCheckedAt: string | null;
  nextCheckAt: string;
  lastStatus: string;
  lastErrorCode: string | null;
  latest: CompetitorSnapshotDto | null;
  /** The reading before `latest`, to show the change. */
  previous: CompetitorSnapshotDto | null;
  version: number;
}

export interface CompetitorProviderDto {
  provider: ProviderId;
  /** At least one account type of this provider can read competitors. */
  trackable: boolean;
  reason: CompetitorReason | null;
  accountTypes: { accountType: string; state: CapabilityState; reason: CompetitorReason | null }[];
}

type Row = Awaited<ReturnType<Tx['competitorProfile']['findFirstOrThrow']>>;
type SnapRow = Awaited<ReturnType<Tx['competitorSnapshot']['findFirstOrThrow']>>;

const snapDto = (s: SnapRow): CompetitorSnapshotDto => ({
  collectedAt: s.collectedAt.toISOString(),
  followers: s.followers === null ? null : Number(s.followers),
  mediaCount: s.mediaCount === null ? null : Number(s.mediaCount),
  avgLikes: s.avgLikes,
  avgComments: s.avgComments,
  sampledPosts: s.sampledPosts,
});

const toDto = (r: Row, snaps: SnapRow[]): CompetitorDto => ({
  id: r.id,
  brandId: r.brandId,
  provider: r.provider,
  handle: r.handle,
  displayName: r.displayName,
  status: r.status as 'active' | 'archived',
  lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
  nextCheckAt: r.nextCheckAt.toISOString(),
  lastStatus: r.lastStatus,
  lastErrorCode: r.lastErrorCode,
  latest: snaps[0] ? snapDto(snaps[0]) : null,
  previous: snaps[1] ? snapDto(snaps[1]) : null,
  version: r.version,
});

const isUnique = (e: unknown): boolean => {
  const x = e as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = x?.code ?? x?.cause?.code;
  return code === 'P2002' || code === '23505';
};

/**
 * Competitor tracking: a brand follows public accounts of other organizations on the providers that expose them
 * through an official API. Reading needs `social.read` (and the brand); following or archiving needs
 * `social.manage_brand`. A provider that offers no such API cannot be followed: the refusal says why, so the
 * screen can show the blocked capability in context. The worker does the reading (see `CompetitorTracker`).
 */
@Injectable()
export class CompetitorsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly brands: BrandsService,
  ) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /** What each provider can do for competitor tracking (the matrix the screen explains blocked entries with). */
  providers(actor: Actor): { items: CompetitorProviderDto[] } {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    const providers = [...new Set(COMPETITOR_SUPPORT.map((c) => c.provider))];
    return {
      items: providers.map((provider) => ({
        provider,
        trackable: providerSupportsCompetitors(provider),
        reason: competitorUnsupportedReason(provider) ?? null,
        accountTypes: COMPETITOR_SUPPORT.filter((c) => c.provider === provider).map((c) => ({
          accountType: c.accountType,
          state: c.state,
          reason: c.reason ?? null,
        })),
      })),
    };
  }

  private async snapshotsOf(tx: Tx, actor: Actor, ids: string[], per: number) {
    if (ids.length === 0) return new Map<string, SnapRow[]>();
    const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT id::text FROM (
        SELECT s.id, row_number() OVER (PARTITION BY s.competitor_id ORDER BY s.collected_at DESC) AS rn
          FROM competitor_snapshots s
         WHERE s.organization_id = ${actor.organizationId}::uuid AND s.competitor_id = ANY(${ids}::uuid[])
      ) x WHERE x.rn <= ${per}`);
    const snaps = rows.length
      ? await tx.competitorSnapshot.findMany({
          where: { organizationId: actor.organizationId, id: { in: rows.map((r) => r.id) } },
          orderBy: { collectedAt: 'desc' },
        })
      : [];
    const by = new Map<string, SnapRow[]>();
    for (const s of snaps) by.set(s.competitorId, [...(by.get(s.competitorId) ?? []), s]);
    return by;
  }

  async list(actor: Actor, q: ListCompetitorsQuery): Promise<{ items: CompetitorDto[] }> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const visible = await this.brands.visibleBrandIds(tx, actor);
      if (q.brandId && visible !== 'all' && !visible.includes(q.brandId)) return { items: [] };
      const rows = await tx.competitorProfile.findMany({
        where: {
          organizationId: actor.organizationId,
          status: q.status,
          ...(q.brandId ? { brandId: q.brandId } : {}),
          ...(visible === 'all' || q.brandId ? {} : { brandId: { in: visible } }),
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: 200,
      });
      const snaps = await this.snapshotsOf(
        tx,
        actor,
        rows.map((r) => r.id),
        2,
      );
      return { items: rows.map((r) => toDto(r, snaps.get(r.id) ?? [])) };
    });
  }

  /** One competitor with its history (newest first, at most 120 readings). */
  async get(
    actor: Actor,
    id: string,
  ): Promise<CompetitorDto & { history: CompetitorSnapshotDto[] }> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const visible = await this.brands.visibleBrandIds(tx, actor);
      const row = await tx.competitorProfile.findFirst({
        where: {
          id,
          organizationId: actor.organizationId,
          ...(visible === 'all' ? {} : { brandId: { in: visible } }),
        },
      });
      if (!row) throw notFound('Competitor');
      const history = await tx.competitorSnapshot.findMany({
        where: { organizationId: actor.organizationId, competitorId: id },
        orderBy: { collectedAt: 'desc' },
        take: 120,
      });
      return { ...toDto(row, history.slice(0, 2)), history: history.map(snapDto) };
    });
  }

  async create(actor: Actor, body: CreateCompetitorBody): Promise<CompetitorDto> {
    authorize(actor.principal, 'social.manage_brand', orgResource(actor.organizationId));
    const provider = body.provider as ProviderId;
    if (!providerSupportsCompetitors(provider)) {
      throw unprocessable(
        COMPETITOR_ERROR.PROVIDER_UNSUPPORTED,
        'This provider offers no way to read another account',
        { provider, reason: competitorUnsupportedReason(provider) },
      );
    }
    try {
      return await this.run(actor, async (tx) => {
        await this.brands.loadVisible(tx, actor, body.brandId);
        const created = await tx.competitorProfile.create({
          data: {
            organizationId: actor.organizationId,
            brandId: body.brandId,
            provider,
            handle: body.handle,
            displayName: body.displayName ?? body.handle,
            createdByMembershipId: actor.membershipId,
          },
        });
        await recordChange(tx, actor, {
          operation: 'social.competitor.create',
          resourceType: 'competitor_profile',
          resourceId: created.id,
          summary: { brandId: body.brandId, provider, handle: body.handle },
        });
        return toDto(created, []);
      });
    } catch (e) {
      if (isUnique(e))
        throw conflict(
          COMPETITOR_ERROR.DUPLICATE,
          'This competitor is already tracked for the brand',
        );
      throw e;
    }
  }

  /** Stops tracking; the readings stay (history is never deleted). */
  async archive(actor: Actor, id: string, body: ArchiveCompetitorBody): Promise<CompetitorDto> {
    authorize(actor.principal, 'social.manage_brand', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const visible = await this.brands.visibleBrandIds(tx, actor);
      const row = await tx.competitorProfile.findFirst({
        where: {
          id,
          organizationId: actor.organizationId,
          ...(visible === 'all' ? {} : { brandId: { in: visible } }),
        },
      });
      if (!row) throw notFound('Competitor');
      if (row.version !== body.expectedVersion) throw staleVersion('Competitor');
      if (row.status === 'archived') return toDto(row, []);
      const res = await tx.competitorProfile.updateMany({
        where: { id, organizationId: actor.organizationId, version: row.version },
        data: { status: 'archived', version: { increment: 1 }, updatedAt: new Date() },
      });
      if (res.count !== 1) throw staleVersion('Competitor');
      const next = await tx.competitorProfile.findFirstOrThrow({
        where: { id, organizationId: actor.organizationId },
      });
      await recordChange(tx, actor, {
        operation: 'social.competitor.archive',
        resourceType: 'competitor_profile',
        resourceId: id,
        summary: { brandId: row.brandId, provider: row.provider, handle: row.handle },
      });
      return toDto(next, []);
    });
  }
}
