import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { notFound, ORG_ERROR, staleVersion, unprocessable } from '../organizations/errors.js';
import { ContentAccess } from './content.access.js';
import { ideaNotOpen } from './content.errors.js';
import { pageOffset } from './content.schemas.js';
import type { CreateIdeaBody, IdeaListQuery, UpdateIdeaBody } from './content.schemas.js';

/** A page of a list endpoint. */
export interface Paged<T> {
  items: T[];
  canWrite: boolean;
  total: number;
  page: number;
  pageSize: number;
}

export interface IdeaDto {
  id: string;
  brandId: string;
  campaignId: string | null;
  title: string;
  description: string | null;
  status: 'open' | 'converted' | 'discarded';
  ownerMembershipId: string;
  targetDate: string | null;
  channels: string[];
  pillar: string | null;
  postId: string | null;
  canWrite: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

type IdeaRow = {
  id: string;
  brandId: string;
  campaignId: string | null;
  title: string;
  description: string | null;
  status: string;
  ownerMembershipId: string;
  targetDate: Date | null;
  channels: string[];
  pillar: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

/** Content ideas of a brand's plan (task 3.2): captured, then converted into a post. */
@Injectable()
export class IdeasService {
  constructor(private readonly access: ContentAccess) {}

  private async toDtos(tx: Tx, actor: Actor, rows: IdeaRow[]): Promise<IdeaDto[]> {
    const posts = rows.length
      ? await tx.contentPost.findMany({
          where: {
            organizationId: actor.organizationId,
            ideaId: { in: rows.map((r) => r.id) },
          },
          select: { id: true, ideaId: true },
          orderBy: { createdAt: 'asc' },
        })
      : [];
    const postOf = new Map(posts.map((p) => [p.ideaId as string, p.id]));
    const canWrite = this.access.canWrite(actor);
    return rows.map((r) => ({
      id: r.id,
      brandId: r.brandId,
      campaignId: r.campaignId,
      title: r.title,
      description: r.description,
      status: r.status as IdeaDto['status'],
      ownerMembershipId: r.ownerMembershipId,
      targetDate: r.targetDate ? r.targetDate.toISOString().slice(0, 10) : null,
      channels: r.channels,
      pillar: r.pillar,
      postId: postOf.get(r.id) ?? null,
      canWrite,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  async loadReadable(tx: Tx, actor: Actor, id: string): Promise<IdeaRow> {
    const row = await tx.contentIdea.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row) throw notFound('Idea');
    await this.access.readableBrand(tx, actor, row.brandId);
    return row;
  }

  /** The campaign (when given) must belong to the same brand. */
  async assertCampaign(
    tx: Tx,
    actor: Actor,
    brandId: string,
    campaignId: string | null | undefined,
  ) {
    if (!campaignId) return;
    const c = await tx.campaign.findFirst({
      where: { id: campaignId, organizationId: actor.organizationId, brandId },
      select: { id: true },
    });
    if (!c) {
      throw unprocessable(
        ORG_ERROR.REFERENCE_INVALID,
        'The campaign does not belong to the brand',
        {
          field: 'campaignId',
        },
      );
    }
  }

  async assertOwner(tx: Tx, actor: Actor, membershipId: string): Promise<void> {
    const m = await tx.membership.findFirst({
      where: { id: membershipId, organizationId: actor.organizationId, status: 'active' },
      select: { id: true },
    });
    if (!m) {
      throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The owner is not an active member', {
        field: 'ownerMembershipId',
      });
    }
  }

  async list(actor: Actor, q: IdeaListQuery): Promise<Paged<IdeaDto>> {
    this.access.assertReadPermission(actor);
    return this.access.run(actor, async (tx) => {
      if (q.brandId) await this.access.readableBrand(tx, actor, q.brandId);
      const visible = await this.access.visibleBrandIds(tx, actor);
      const where = {
        organizationId: actor.organizationId,
        ...(q.brandId
          ? { brandId: q.brandId }
          : visible === 'all'
            ? {}
            : { brandId: { in: visible } }),
        ...(q.status === 'all' ? {} : { status: q.status }),
        ...(q.q ? { title: { contains: q.q, mode: 'insensitive' as const } } : {}),
      };
      const total = await tx.contentIdea.count({ where });
      const rows = await tx.contentIdea.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: pageOffset(q),
        take: q.pageSize,
      });
      return {
        items: await this.toDtos(tx, actor, rows),
        canWrite: this.access.canWrite(actor),
        total,
        page: q.page,
        pageSize: q.pageSize,
      };
    });
  }

  async get(actor: Actor, id: string): Promise<IdeaDto> {
    this.access.assertReadPermission(actor);
    return this.access.run(actor, async (tx) => {
      const [dto] = await this.toDtos(tx, actor, [await this.loadReadable(tx, actor, id)]);
      return dto as IdeaDto;
    });
  }

  async create(actor: Actor, body: CreateIdeaBody): Promise<IdeaDto> {
    return this.access.run(actor, async (tx) => {
      await this.access.writableBrand(tx, actor, body.brandId);
      await this.assertCampaign(tx, actor, body.brandId, body.campaignId);
      if (body.ownerMembershipId) await this.assertOwner(tx, actor, body.ownerMembershipId);
      const row = await tx.contentIdea.create({
        data: {
          organizationId: actor.organizationId,
          brandId: body.brandId,
          campaignId: body.campaignId ?? null,
          title: body.title,
          description: body.description ?? null,
          ownerMembershipId: body.ownerMembershipId ?? actor.membershipId,
          targetDate: body.targetDate ? new Date(`${body.targetDate}T00:00:00Z`) : null,
          channels: body.channels ?? [],
          pillar: body.pillar ?? null,
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'content.idea.create',
        resourceType: 'content_idea',
        resourceId: row.id,
        summary: { after: { title: row.title, brandId: row.brandId } },
        eventType: 'content.idea.created',
      });
      const [dto] = await this.toDtos(tx, actor, [row]);
      return dto as IdeaDto;
    });
  }

  async update(actor: Actor, id: string, body: UpdateIdeaBody): Promise<IdeaDto> {
    this.access.assertWritePermission(actor);
    return this.access.run(actor, async (tx) => {
      const before = await this.loadReadable(tx, actor, id);
      if (before.status === 'converted') throw ideaNotOpen(before.status);
      const { expectedVersion, targetDate, ...rest } = body;
      if (rest.campaignId !== undefined)
        await this.assertCampaign(tx, actor, before.brandId, rest.campaignId);
      if (rest.ownerMembershipId) await this.assertOwner(tx, actor, rest.ownerMembershipId);
      const res = await tx.contentIdea.updateMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
        data: {
          ...rest,
          ...(targetDate !== undefined
            ? { targetDate: targetDate ? new Date(`${targetDate}T00:00:00Z`) : null }
            : {}),
        },
      });
      if (res.count === 0) throw staleVersion('Idea');
      const after = await tx.contentIdea.findUniqueOrThrow({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'content.idea.update',
        resourceType: 'content_idea',
        resourceId: id,
        summary: {
          before: { title: before.title, status: before.status },
          after: { title: after.title, status: after.status },
        },
        eventType: 'content.idea.updated',
      });
      const [dto] = await this.toDtos(tx, actor, [after]);
      return dto as IdeaDto;
    });
  }
}
