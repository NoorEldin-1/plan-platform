import { decodeKeyCursor, encodeKeyCursor } from './brands.pagination.js';
import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { orgResource } from '@plan/permissions';
import { uniqueViolationText } from '../../common/error.filter.js';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize } from '../organizations/authz.js';
import {
  conflict,
  notFound,
  ORG_ERROR,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import { seesAllBrands } from './brands.access.js';
import type {
  AddBrandMemberBody,
  AssignAccountBody,
  BrandListQuery,
  CreateBrandBody,
  UpdateBrandBody,
} from './brands.schemas.js';

export interface BrandMemberDto {
  membershipId: string;
  displayName: string;
  addedAt: string;
}

export interface BrandAccountDto {
  socialAccountId: string;
  provider: string;
  displayName: string;
  status: string;
}

export interface BrandDto {
  id: string;
  name: string;
  description: string | null;
  timezone: string;
  status: 'active' | 'archived';
  memberCount: number;
  accountCount: number;
  canManage: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface BrandDetailDto extends BrandDto {
  members: BrandMemberDto[];
  accounts: BrandAccountDto[];
}

type BrandRow = {
  id: string;
  name: string;
  description: string | null;
  timezone: string;
  status: 'active' | 'archived';
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Brands (task 3.1). Reading needs `social.read`; a plain reader sees only the brands they belong to, a brand or
 * campaign manager sees all. Writing needs `social.manage_brand` (organization-wide).
 */
@Injectable()
export class BrandsService {
  constructor(@Inject(DB) private readonly db: PrismaClient) {}

  run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /**
   * Runs a write whose check-then-insert can lose a race against the unique index: the loser (the database aborted
   * its transaction) gets the same 409 the pre-check would have produced.
   */
  private async onUnique<T>(code: string, message: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (uniqueViolationText(e) !== null) throw conflict(code, message);
      throw e;
    }
  }

  private canManage(actor: Actor): boolean {
    try {
      authorize(actor.principal, 'social.manage_brand', orgResource(actor.organizationId));
      return true;
    } catch {
      return false;
    }
  }

  private assertManage(actor: Actor): void {
    authorize(actor.principal, 'social.manage_brand', orgResource(actor.organizationId));
  }

  /** Brand ids the actor belongs to, or `'all'`. */
  async visibleBrandIds(tx: Tx, actor: Actor): Promise<'all' | string[]> {
    if (seesAllBrands(actor.principal)) return 'all';
    const rows = await tx.brandMember.findMany({
      where: { organizationId: actor.organizationId, membershipId: actor.membershipId },
      select: { brandId: true },
    });
    return rows.map((r) => r.brandId);
  }

  /** Loads a brand the actor may see; a hidden or foreign brand is a 404 (no existence oracle). */
  async loadVisible(tx: Tx, actor: Actor, id: string): Promise<BrandRow> {
    const visible = await this.visibleBrandIds(tx, actor);
    if (visible !== 'all' && !visible.includes(id)) throw notFound('Brand');
    const row = await tx.brand.findFirst({ where: { id, organizationId: actor.organizationId } });
    if (!row) throw notFound('Brand');
    return row;
  }

  private async toDtos(tx: Tx, actor: Actor, rows: BrandRow[]): Promise<BrandDto[]> {
    const ids = rows.map((r) => r.id);
    const [members, accounts] = await Promise.all([
      tx.brandMember.groupBy({
        by: ['brandId'],
        where: { organizationId: actor.organizationId, brandId: { in: ids } },
        _count: { _all: true },
      }),
      tx.socialAccount.groupBy({
        by: ['brandId'],
        where: { organizationId: actor.organizationId, brandId: { in: ids } },
        _count: { _all: true },
      }),
    ]);
    const m = new Map(members.map((x) => [x.brandId, x._count._all]));
    const a = new Map(accounts.map((x) => [x.brandId as string, x._count._all]));
    const canManage = this.canManage(actor);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      timezone: r.timezone,
      status: r.status,
      memberCount: m.get(r.id) ?? 0,
      accountCount: a.get(r.id) ?? 0,
      canManage,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  private async detail(tx: Tx, actor: Actor, row: BrandRow): Promise<BrandDetailDto> {
    const [dto] = await this.toDtos(tx, actor, [row]);
    const [members, accounts] = await Promise.all([
      tx.brandMember.findMany({
        where: { organizationId: actor.organizationId, brandId: row.id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      tx.socialAccount.findMany({
        where: { organizationId: actor.organizationId, brandId: row.id },
        orderBy: [{ connectedAt: 'asc' }, { id: 'asc' }],
        select: { id: true, provider: true, displayName: true, status: true },
      }),
    ]);
    const people = await tx.membership.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: members.map((x) => x.membershipId) },
      },
      select: { id: true, user: { select: { displayName: true } } },
    });
    const name = new Map(people.map((p) => [p.id, p.user.displayName]));
    return {
      ...(dto as BrandDto),
      members: members.map((x) => ({
        membershipId: x.membershipId,
        displayName: name.get(x.membershipId) ?? '',
        addedAt: x.createdAt.toISOString(),
      })),
      accounts: accounts.map((x) => ({
        socialAccountId: x.id,
        provider: x.provider,
        displayName: x.displayName,
        status: x.status,
      })),
    };
  }

  async list(
    actor: Actor,
    query: BrandListQuery,
  ): Promise<{ items: BrandDto[]; canManage: boolean; nextCursor: string | null }> {
    return this.run(actor, async (tx) => {
      const visible = await this.visibleBrandIds(tx, actor);
      const after = decodeKeyCursor(query.cursor);
      const found = await tx.brand.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(visible === 'all' ? {} : { id: { in: visible } }),
          ...(query.status === 'all' ? {} : { status: query.status }),
          ...(query.q ? { name: { contains: query.q, mode: 'insensitive' as const } } : {}),
          ...(after
            ? {
                OR: [{ name: { gt: after.key } }, { name: after.key, id: { gt: after.id } }],
              }
            : {}),
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
      const rows = found.slice(0, query.limit);
      const last = rows[rows.length - 1];
      return {
        items: await this.toDtos(tx, actor, rows),
        canManage: this.canManage(actor),
        nextCursor: found.length > query.limit && last ? encodeKeyCursor(last.name, last.id) : null,
      };
    });
  }

  async get(actor: Actor, id: string): Promise<BrandDetailDto> {
    return this.run(actor, async (tx) =>
      this.detail(tx, actor, await this.loadVisible(tx, actor, id)),
    );
  }

  async create(actor: Actor, body: CreateBrandBody): Promise<BrandDetailDto> {
    this.assertManage(actor);
    return this.onUnique('BRAND_NAME_TAKEN', 'A brand with this name already exists', () =>
      this.run(actor, async (tx) => {
        const taken = await tx.brand.findFirst({
          where: {
            organizationId: actor.organizationId,
            name: { equals: body.name, mode: 'insensitive' },
          },
          select: { id: true },
        });
        if (taken) throw conflict('BRAND_NAME_TAKEN', 'A brand with this name already exists');
        const row = await tx.brand.create({
          data: {
            organizationId: actor.organizationId,
            name: body.name,
            description: body.description ?? null,
            timezone: body.timezone,
            createdByMembershipId: actor.membershipId,
          },
        });
        await tx.brandMember.create({
          data: {
            organizationId: actor.organizationId,
            brandId: row.id,
            membershipId: actor.membershipId,
            addedByMembershipId: actor.membershipId,
          },
        });
        await recordChange(tx, actor, {
          operation: 'brand.create',
          resourceType: 'brand',
          resourceId: row.id,
          summary: { after: { name: row.name, timezone: row.timezone } },
          eventType: 'brand.created',
        });
        return this.detail(tx, actor, row);
      }),
    );
  }

  async update(actor: Actor, id: string, body: UpdateBrandBody): Promise<BrandDetailDto> {
    this.assertManage(actor);
    return this.onUnique('BRAND_NAME_TAKEN', 'A brand with this name already exists', () =>
      this.run(actor, async (tx) => {
        const before = await tx.brand.findFirst({
          where: { id, organizationId: actor.organizationId },
        });
        if (!before) throw notFound('Brand');
        const { expectedVersion, ...changes } = body;
        if (changes.name && changes.name.toLowerCase() !== before.name.toLowerCase()) {
          const taken = await tx.brand.findFirst({
            where: {
              organizationId: actor.organizationId,
              id: { not: id },
              name: { equals: changes.name, mode: 'insensitive' },
            },
            select: { id: true },
          });
          if (taken) throw conflict('BRAND_NAME_TAKEN', 'A brand with this name already exists');
        }
        const res = await tx.brand.updateMany({
          where: { id, organizationId: actor.organizationId, version: expectedVersion },
          data: changes,
        });
        if (res.count === 0) throw staleVersion('Brand');
        const after = await tx.brand.findUniqueOrThrow({ where: { id } });
        await recordChange(tx, actor, {
          operation: 'brand.update',
          resourceType: 'brand',
          resourceId: id,
          summary: {
            before: { name: before.name, timezone: before.timezone, status: before.status },
            after: { name: after.name, timezone: after.timezone, status: after.status },
          },
          eventType: 'brand.updated',
        });
        return this.detail(tx, actor, after);
      }),
    );
  }

  async addMember(actor: Actor, id: string, body: AddBrandMemberBody): Promise<BrandDetailDto> {
    this.assertManage(actor);
    return this.run(actor, async (tx) => {
      const brand = await tx.brand.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!brand) throw notFound('Brand');
      const m = await tx.membership.findFirst({
        where: {
          id: body.membershipId,
          organizationId: actor.organizationId,
          status: 'active',
        },
        select: { id: true },
      });
      if (!m) {
        throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'The member is not an active member', {
          field: 'membershipId',
        });
      }
      const exists = await tx.brandMember.findFirst({
        where: { organizationId: actor.organizationId, brandId: id, membershipId: m.id },
        select: { id: true },
      });
      if (!exists) {
        await tx.brandMember.create({
          data: {
            organizationId: actor.organizationId,
            brandId: id,
            membershipId: m.id,
            addedByMembershipId: actor.membershipId,
          },
        });
        await recordChange(tx, actor, {
          operation: 'brand.member_add',
          resourceType: 'brand',
          resourceId: id,
          summary: { membershipId: m.id },
          eventType: 'brand.member_added',
        });
      }
      return this.detail(tx, actor, brand);
    });
  }

  async removeMember(actor: Actor, id: string, membershipId: string): Promise<void> {
    this.assertManage(actor);
    await this.run(actor, async (tx) => {
      const brand = await tx.brand.findFirst({
        where: { id, organizationId: actor.organizationId },
        select: { id: true },
      });
      if (!brand) throw notFound('Brand');
      const res = await tx.brandMember.deleteMany({
        where: { organizationId: actor.organizationId, brandId: id, membershipId },
      });
      if (res.count === 0) throw notFound('Brand member');
      await recordChange(tx, actor, {
        operation: 'brand.member_remove',
        resourceType: 'brand',
        resourceId: id,
        summary: { membershipId },
        eventType: 'brand.member_removed',
      });
    });
  }

  /**
   * `social_accounts.brand_id` is the single source of truth. The claim is one conditional UPDATE, so two brands
   * racing for the same account cannot both win: the loser matches no row and gets 409.
   */
  async assignAccount(actor: Actor, id: string, body: AssignAccountBody): Promise<BrandDetailDto> {
    this.assertManage(actor);
    return this.run(actor, async (tx) => {
      const brand = await tx.brand.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!brand) throw notFound('Brand');
      if (brand.status === 'archived') {
        throw conflict(ORG_ERROR.INVALID_STATE, 'An archived brand cannot get new accounts');
      }
      const where = { id: body.socialAccountId, organizationId: actor.organizationId };
      const account = await tx.socialAccount.findFirst({ where, select: { brandId: true } });
      if (!account) throw notFound('Social account');
      if (account.brandId !== id) {
        const claimed = await tx.socialAccount.updateMany({
          where: { ...where, brandId: null },
          data: { brandId: id },
        });
        if (claimed.count === 0) {
          throw conflict('ACCOUNT_ALREADY_ASSIGNED', 'The account is assigned to another brand');
        }
        await recordChange(tx, actor, {
          operation: 'brand.account_assign',
          resourceType: 'brand',
          resourceId: id,
          summary: { socialAccountId: body.socialAccountId },
          eventType: 'brand.account_assigned',
        });
      }
      return this.detail(tx, actor, brand);
    });
  }

  async unassignAccount(actor: Actor, id: string, socialAccountId: string): Promise<void> {
    this.assertManage(actor);
    await this.run(actor, async (tx) => {
      const brand = await tx.brand.findFirst({
        where: { id, organizationId: actor.organizationId },
        select: { id: true },
      });
      if (!brand) throw notFound('Brand');
      const res = await tx.socialAccount.updateMany({
        where: { id: socialAccountId, organizationId: actor.organizationId, brandId: id },
        data: { brandId: null },
      });
      if (res.count === 0) throw notFound('Brand account');
      await recordChange(tx, actor, {
        operation: 'brand.account_unassign',
        resourceType: 'brand',
        resourceId: id,
        summary: { socialAccountId },
        eventType: 'brand.account_unassigned',
      });
    });
  }
}
