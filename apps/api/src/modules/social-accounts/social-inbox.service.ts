import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import { BrandsService } from '../brands/brands.service.js';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import { notFound, staleVersion, unprocessable } from '../organizations/errors.js';
import type { ListInboxQuery, UpdateInboxItemBody } from './social-inbox.schemas.js';

export const INBOX_ERROR = { ASSIGNEE_INVALID: 'INBOX_ASSIGNEE_INVALID' } as const;

export interface InboxItemDto {
  id: string;
  socialAccountId: string;
  provider: string;
  kind: 'comment' | 'message' | 'mention';
  author: string;
  body: string;
  occurredAt: string;
  status: 'open' | 'done';
  assigneeMembershipId: string | null;
  handledAt: string | null;
  version: number;
}

export interface InboxSyncDto {
  socialAccountId: string;
  lastAttemptAt: string;
  nextPullAt: string;
  lastStatus: string;
  lastErrorCode: string | null;
  itemsStored: number;
}

type ItemRow = Awaited<ReturnType<Tx['socialInboxItem']['findFirstOrThrow']>>;

const toDto = (r: ItemRow): InboxItemDto => ({
  id: r.id,
  socialAccountId: r.socialAccountId,
  provider: r.provider,
  kind: r.kind as InboxItemDto['kind'],
  author: r.author,
  body: r.body,
  occurredAt: r.occurredAt.toISOString(),
  status: r.status as InboxItemDto['status'],
  assigneeMembershipId: r.assigneeMembershipId,
  handledAt: r.handledAt?.toISOString() ?? null,
  version: r.version,
});

/**
 * The community inbox (comments, messages, mentions pulled by the worker). Reading needs `social.read`; closing,
 * reopening and assigning need `social.publish`. Items of an account whose brand the caller cannot see are neither
 * listed nor changeable (same rule as the analytics). Nothing here talks to a provider.
 */
@Injectable()
export class SocialInboxService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly brands: BrandsService,
  ) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /** Accounts of brands the caller can see (an account without a brand is visible to callers that see all brands). */
  private async visibleAccountIds(tx: Tx, actor: Actor): Promise<string[] | 'all'> {
    const visible = await this.brands.visibleBrandIds(tx, actor);
    if (visible === 'all') return 'all';
    const rows = await tx.socialAccount.findMany({
      where: { organizationId: actor.organizationId, brandId: { in: visible } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  async list(
    actor: Actor,
    q: ListInboxQuery,
  ): Promise<{ items: InboxItemDto[]; total: number; hasMore: boolean }> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const visible = await this.visibleAccountIds(tx, actor);
      const where: Prisma.SocialInboxItemWhereInput = {
        organizationId: actor.organizationId,
        ...(q.status === 'all' ? {} : { status: q.status }),
        ...(q.kind ? { kind: q.kind } : {}),
        ...(q.accountId ? { socialAccountId: q.accountId } : {}),
        ...(visible === 'all' ? {} : { socialAccountId: { in: visible } }),
      };
      // an explicit account the caller cannot see yields nothing (never an existence oracle)
      if (q.accountId && visible !== 'all' && !visible.includes(q.accountId))
        return { items: [], total: 0, hasMore: false };
      if (q.accountId && visible !== 'all') where.socialAccountId = q.accountId;
      const [rows, total] = await Promise.all([
        tx.socialInboxItem.findMany({
          where,
          orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
          skip: q.offset,
          take: q.limit,
        }),
        tx.socialInboxItem.count({ where }),
      ]);
      return { items: rows.map(toDto), total, hasMore: q.offset + rows.length < total };
    });
  }

  /** Why an account has (or has no) items: the last poll outcome per visible account. */
  async sync(actor: Actor): Promise<{ items: InboxSyncDto[] }> {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const visible = await this.visibleAccountIds(tx, actor);
      const rows = await tx.socialInboxPull.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(visible === 'all' ? {} : { socialAccountId: { in: visible } }),
        },
        orderBy: { socialAccountId: 'asc' },
        take: 500,
      });
      return {
        items: rows.map((r) => ({
          socialAccountId: r.socialAccountId,
          lastAttemptAt: r.lastAttemptAt.toISOString(),
          nextPullAt: r.nextPullAt.toISOString(),
          lastStatus: r.lastStatus,
          lastErrorCode: r.lastErrorCode,
          itemsStored: r.itemsStored,
        })),
      };
    });
  }

  async update(actor: Actor, id: string, body: UpdateInboxItemBody): Promise<InboxItemDto> {
    authorize(actor.principal, 'social.publish', orgResource(actor.organizationId));
    return this.run(actor, async (tx) => {
      const visible = await this.visibleAccountIds(tx, actor);
      const row = await tx.socialInboxItem.findFirst({
        where: {
          id,
          organizationId: actor.organizationId,
          ...(visible === 'all' ? {} : { socialAccountId: { in: visible } }),
        },
      });
      if (!row) throw notFound('Inbox item');
      if (row.version !== body.expectedVersion) throw staleVersion('Inbox item');
      if (body.assigneeMembershipId) {
        const m = await tx.membership.findFirst({
          where: {
            id: body.assigneeMembershipId,
            organizationId: actor.organizationId,
            status: 'active',
          },
          select: { id: true },
        });
        if (!m)
          throw unprocessable(INBOX_ERROR.ASSIGNEE_INVALID, 'The assignee is not an active member');
      }
      const now = new Date();
      const data: Prisma.SocialInboxItemUncheckedUpdateManyInput = {
        version: { increment: 1 },
        updatedAt: now,
      };
      if (body.status === 'done') {
        data.status = 'done';
        data.handledAt = now;
        data.handledByMembershipId = actor.membershipId;
      } else if (body.status === 'open') {
        data.status = 'open';
        data.handledAt = null;
        data.handledByMembershipId = null;
      }
      if (body.assigneeMembershipId !== undefined)
        data.assigneeMembershipId = body.assigneeMembershipId;
      // optimistic lock in the statement itself: a concurrent change makes it match nothing
      const res = await tx.socialInboxItem.updateMany({
        where: { id, organizationId: actor.organizationId, version: row.version },
        data,
      });
      if (res.count !== 1) throw staleVersion('Inbox item');
      const next = await tx.socialInboxItem.findFirstOrThrow({
        where: { id, organizationId: actor.organizationId },
      });
      await recordChange(tx, actor, {
        operation: 'social.inbox.update',
        resourceType: 'social_inbox_item',
        resourceId: id,
        summary: {
          status: { from: row.status, to: next.status },
          assignee: { from: row.assigneeMembershipId, to: next.assigneeMembershipId },
        },
      });
      return toDto(next);
    });
  }
}
