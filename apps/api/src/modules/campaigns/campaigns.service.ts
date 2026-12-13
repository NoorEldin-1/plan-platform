import { decodeKeyCursor, encodeKeyCursor } from '../brands/brands.pagination.js';
import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import {
  conflict,
  malformedId,
  notFound,
  ORG_ERROR,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import { BrandsService } from '../brands/index.js';
import type {
  CampaignListQuery,
  CreateCampaignBody,
  UpdateCampaignBody,
} from './campaigns.schemas.js';

export interface CampaignKpi {
  name: string;
  target?: number | null;
  unit?: string | null;
}

export interface CampaignDto {
  id: string;
  brandId: string;
  brandName: string;
  name: string;
  objective: string | null;
  status: 'draft' | 'planned' | 'active' | 'paused' | 'completed' | 'cancelled';
  startDate: string;
  endDate: string;
  owner: { membershipId: string; displayName: string };
  /** Exact decimal as a string so the amount never drifts; `null` when no budget is set. */
  budget: string | null;
  currency: string | null;
  channels: string[];
  kpis: CampaignKpi[];
  canManage: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

const dayOf = (d: Date): string => d.toISOString().slice(0, 10);

type Row = Awaited<ReturnType<Tx['campaign']['findMany']>>[number];

/** Campaigns (task 3.1). Reading follows brand visibility; writing needs `social.manage_campaign`. */
@Injectable()
export class CampaignsService {
  constructor(private readonly brands: BrandsService) {}

  private canManage(actor: Actor): boolean {
    try {
      authorize(actor.principal, 'social.manage_campaign', orgResource(actor.organizationId));
      return true;
    } catch {
      return false;
    }
  }

  private assertManage(actor: Actor): void {
    authorize(actor.principal, 'social.manage_campaign', orgResource(actor.organizationId));
  }

  private async assertOwner(tx: Tx, actor: Actor, membershipId: string): Promise<void> {
    const m = await tx.membership.findFirst({
      where: {
        id: membershipId,
        organizationId: actor.organizationId,
        status: 'active',
      },
      select: { id: true },
    });
    if (!m) {
      throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The owner is not an active member', {
        field: 'ownerMembershipId',
      });
    }
  }

  private async toDtos(tx: Tx, actor: Actor, rows: Row[]): Promise<CampaignDto[]> {
    const [brandRows, people] = await Promise.all([
      tx.brand.findMany({
        where: { organizationId: actor.organizationId, id: { in: rows.map((r) => r.brandId) } },
        select: { id: true, name: true },
      }),
      tx.membership.findMany({
        where: {
          organizationId: actor.organizationId,
          id: { in: rows.map((r) => r.ownerMembershipId) },
        },
        select: { id: true, user: { select: { displayName: true } } },
      }),
    ]);
    const brand = new Map(brandRows.map((b) => [b.id, b.name]));
    const person = new Map(people.map((p) => [p.id, p.user.displayName]));
    const canManage = this.canManage(actor);
    return rows.map((r) => ({
      id: r.id,
      brandId: r.brandId,
      brandName: brand.get(r.brandId) ?? '',
      name: r.name,
      objective: r.objective,
      status: r.status,
      startDate: dayOf(r.startDate),
      endDate: dayOf(r.endDate),
      owner: {
        membershipId: r.ownerMembershipId,
        displayName: person.get(r.ownerMembershipId) ?? '',
      },
      budget: r.budget === null ? null : r.budget.toFixed(2),
      currency: r.currency,
      channels: r.channels,
      kpis: r.kpis as unknown as CampaignKpi[],
      canManage,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async list(
    actor: Actor,
    query: CampaignListQuery,
  ): Promise<{ items: CampaignDto[]; canManage: boolean; nextCursor: string | null }> {
    return this.brands.run(actor, async (tx) => {
      const visible = await this.brands.visibleBrandIds(tx, actor);
      if (query.brandId && visible !== 'all' && !visible.includes(query.brandId)) {
        return { items: [], canManage: this.canManage(actor), nextCursor: null };
      }
      const after = decodeKeyCursor(query.cursor);
      const afterDate = after ? new Date(after.key) : undefined;
      if (afterDate && Number.isNaN(afterDate.getTime())) throw malformedId('cursor');
      const found = await tx.campaign.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(query.brandId
            ? { brandId: query.brandId }
            : visible === 'all'
              ? {}
              : { brandId: { in: visible } }),
          ...(query.status === 'all' ? {} : { status: query.status }),
          ...(query.q ? { name: { contains: query.q, mode: 'insensitive' as const } } : {}),
          ...(after && afterDate
            ? {
                OR: [
                  { startDate: { lt: afterDate } },
                  { startDate: afterDate, id: { gt: after.id } },
                ],
              }
            : {}),
        },
        orderBy: [{ startDate: 'desc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const rows = found.slice(0, query.limit);
      const last = rows[rows.length - 1];
      return {
        items: await this.toDtos(tx, actor, rows),
        canManage: this.canManage(actor),
        nextCursor:
          found.length > query.limit && last
            ? encodeKeyCursor(dayOf(last.startDate), last.id)
            : null,
      };
    });
  }

  private async loadVisible(tx: Tx, actor: Actor, id: string): Promise<Row> {
    const row = await tx.campaign.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row) throw notFound('Campaign');
    const visible = await this.brands.visibleBrandIds(tx, actor);
    if (visible !== 'all' && !visible.includes(row.brandId)) throw notFound('Campaign');
    return row;
  }

  async get(actor: Actor, id: string): Promise<CampaignDto> {
    return this.brands.run(actor, async (tx) => {
      const [dto] = await this.toDtos(tx, actor, [await this.loadVisible(tx, actor, id)]);
      return dto as CampaignDto;
    });
  }

  async create(actor: Actor, body: CreateCampaignBody): Promise<CampaignDto> {
    this.assertManage(actor);
    return this.brands.run(actor, async (tx) => {
      const brand = await this.brands.loadVisible(tx, actor, body.brandId).catch(() => {
        throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The brand does not exist', {
          field: 'brandId',
        });
      });
      if (brand.status === 'archived') {
        throw conflict(ORG_ERROR.INVALID_STATE, 'An archived brand cannot get new campaigns');
      }
      const ownerId = body.ownerMembershipId ?? actor.membershipId;
      await this.assertOwner(tx, actor, ownerId);
      const row = await tx.campaign.create({
        data: {
          organizationId: actor.organizationId,
          brandId: body.brandId,
          name: body.name,
          objective: body.objective ?? null,
          ...(body.status ? { status: body.status } : {}),
          startDate: new Date(body.startDate),
          endDate: new Date(body.endDate),
          ownerMembershipId: ownerId,
          budget: body.budget ?? null,
          currency: body.currency ?? null,
          channels: body.channels ?? [],
          kpis: body.kpis ?? [],
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'campaign.create',
        resourceType: 'campaign',
        resourceId: row.id,
        summary: { after: { name: row.name, brandId: row.brandId, status: row.status } },
        eventType: 'campaign.created',
      });
      const [dto] = await this.toDtos(tx, actor, [row]);
      return dto as CampaignDto;
    });
  }

  async update(actor: Actor, id: string, body: UpdateCampaignBody): Promise<CampaignDto> {
    this.assertManage(actor);
    return this.brands.run(actor, async (tx) => {
      const before = await tx.campaign.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!before) throw notFound('Campaign');
      const { expectedVersion, startDate, endDate, ...rest } = body;
      const start = startDate ?? dayOf(before.startDate);
      const end = endDate ?? dayOf(before.endDate);
      if (end < start) {
        throw unprocessable(ORG_ERROR.VALIDATION_FAILED, 'The request is not valid', {
          fields: { endDate: ['End is before start'] },
        });
      }
      const nextBudget = rest.budget === undefined ? before.budget : rest.budget;
      const nextCurrency = rest.currency === undefined ? before.currency : rest.currency;
      if (nextBudget !== null && nextCurrency === null) {
        throw unprocessable(ORG_ERROR.VALIDATION_FAILED, 'The request is not valid', {
          fields: { currency: ['A budget needs a currency'] },
        });
      }
      if (rest.brandId && rest.brandId !== before.brandId) {
        const brand = await this.brands.loadVisible(tx, actor, rest.brandId).catch(() => {
          throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The brand does not exist', {
            field: 'brandId',
          });
        });
        if (brand.status === 'archived') {
          throw conflict(ORG_ERROR.INVALID_STATE, 'An archived brand cannot get new campaigns');
        }
      }
      if (rest.ownerMembershipId) await this.assertOwner(tx, actor, rest.ownerMembershipId);
      const res = await tx.campaign.updateMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
        data: {
          ...rest,
          ...(startDate ? { startDate: new Date(startDate) } : {}),
          ...(endDate ? { endDate: new Date(endDate) } : {}),
        },
      });
      if (res.count === 0) throw staleVersion('Campaign');
      const after = await tx.campaign.findUniqueOrThrow({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'campaign.update',
        resourceType: 'campaign',
        resourceId: id,
        summary: {
          before: { name: before.name, brandId: before.brandId, status: before.status },
          after: { name: after.name, brandId: after.brandId, status: after.status },
        },
        eventType: 'campaign.updated',
      });
      const [dto] = await this.toDtos(tx, actor, [after]);
      return dto as CampaignDto;
    });
  }
}
