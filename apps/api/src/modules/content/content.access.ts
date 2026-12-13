import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import { flushAfterCommit } from '../../database/after-commit.js';
import { DB } from '../../database/database.module.js';
import { BrandsService } from '../brands/brands.service.js';
import type { Actor } from '../organizations/actor.js';
import { authorize } from '../organizations/authz.js';
import { conflict } from '../organizations/errors.js';

/**
 * Who may see and change content. Content belongs to a brand: reading needs `social.read` and visibility of the
 * brand (member, or a brand/campaign manager); writing needs `social.create_content` on top. A brand the actor
 * cannot see is a 404 everywhere (no existence oracle).
 */
@Injectable()
export class ContentAccess {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    readonly brands: BrandsService,
  ) {}

  async run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    let last: Tx | undefined;
    const result = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) => {
        last = tx;
        return fn(tx);
      },
      { db: this.db },
    );
    await flushAfterCommit(last); // approver notifications of a submission: only a committed transaction gets here
    return result;
  }

  canWrite(actor: Actor): boolean {
    return can(actor.principal, 'social.create_content', orgResource(actor.organizationId));
  }

  /** Whether the actor can cancel or reschedule content: content creators and publishers. */
  canCancel(actor: Actor): boolean {
    const org = orgResource(actor.organizationId);
    return (
      can(actor.principal, 'social.create_content', org) ||
      can(actor.principal, 'social.schedule', org)
    );
  }

  assertWritePermission(actor: Actor): void {
    authorize(actor.principal, 'social.create_content', orgResource(actor.organizationId));
  }

  assertReadPermission(actor: Actor): void {
    authorize(actor.principal, 'social.read', orgResource(actor.organizationId));
  }

  /** The brand, when the actor may see it (404 otherwise). */
  async readableBrand(tx: Tx, actor: Actor, brandId: string) {
    this.assertReadPermission(actor);
    return this.brands.loadVisible(tx, actor, brandId);
  }

  /** The brand, when the actor may create content in it: permission, visibility, and not archived. */
  async writableBrand(tx: Tx, actor: Actor, brandId: string) {
    this.assertWritePermission(actor);
    const brand = await this.brands.loadVisible(tx, actor, brandId);
    if (brand.status !== 'active') throw conflict('BRAND_ARCHIVED', 'The brand is archived');
    return brand;
  }

  async visibleBrandIds(tx: Tx, actor: Actor): Promise<'all' | string[]> {
    return this.brands.visibleBrandIds(tx, actor);
  }
}
