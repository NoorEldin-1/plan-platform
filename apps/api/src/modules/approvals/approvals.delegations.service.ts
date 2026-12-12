import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { authorize, holdsAnywhere } from '../organizations/authz.js';
import { conflict, forbidden, notFound } from '../organizations/errors.js';
import {
  afterCursor,
  decodeCursor,
  ORDER,
  toPage,
  type Page,
} from '../organizations/pagination.js';
import { APPROVAL_ERROR, delegateIneligible, delegationWindow } from './approvals.errors.js';
import { APPROVAL_CLOCK, type ApprovalClock } from './approvals.clock.js';
import { APPROVAL_EVENT } from '@plan/workflow-engine/store';
import type { CreateDelegationBody, DelegationListQuery } from './approvals.schemas.js';

export interface DelegationDto {
  id: string;
  delegatorMembershipId: string;
  delegateMembershipId: string;
  startsAt: string;
  endsAt: string;
  resourceTypes: string[];
  reason: string | null;
  createdByMembershipId: string;
  revokedAt: string | null;
  revokedByMembershipId: string | null;
  createdAt: string;
  /** Effective right now (started, not ended, not revoked). */
  active: boolean;
}

const MAX_SPAN_MS = 365 * 24 * 3_600_000;

type Row = {
  id: string;
  delegatorMembershipId: string;
  delegateMembershipId: string;
  startsAt: Date;
  endsAt: Date;
  resourceTypes: string[];
  reason: string | null;
  createdByMembershipId: string;
  revokedAt: Date | null;
  revokedByMembershipId: string | null;
  createdAt: Date;
};

export function toDelegationDto(d: Row, now: Date): DelegationDto {
  return {
    id: d.id,
    delegatorMembershipId: d.delegatorMembershipId,
    delegateMembershipId: d.delegateMembershipId,
    startsAt: d.startsAt.toISOString(),
    endsAt: d.endsAt.toISOString(),
    resourceTypes: d.resourceTypes,
    reason: d.reason,
    createdByMembershipId: d.createdByMembershipId,
    revokedAt: d.revokedAt ? d.revokedAt.toISOString() : null,
    revokedByMembershipId: d.revokedByMembershipId,
    createdAt: d.createdAt.toISOString(),
    active:
      d.revokedAt === null &&
      d.startsAt.getTime() <= now.getTime() &&
      now.getTime() < d.endsAt.getTime(),
  };
}

@Injectable()
export class ApprovalDelegationsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(APPROVAL_CLOCK) private readonly clock: ApprovalClock,
  ) {}

  private tx<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private canManageAll(actor: Actor): boolean {
    return can(actor.principal, 'approval.manage_templates', orgResource(actor.organizationId));
  }

  async create(actor: Actor, body: CreateDelegationBody): Promise<DelegationDto> {
    const now = this.clock.now();
    const delegatorId = body.delegatorMembershipId ?? actor.membershipId;
    if (delegatorId === actor.membershipId) {
      if (!holdsAnywhere(actor.principal, 'approval.delegate')) throw forbidden();
    } else {
      authorize(actor.principal, 'approval.manage_templates', orgResource(actor.organizationId));
    }
    if (body.delegateMembershipId === delegatorId) {
      throw delegateIneligible('A member cannot delegate to themselves');
    }
    const startsAt = body.startsAt ? new Date(body.startsAt) : now;
    const endsAt = new Date(body.endsAt);
    if (endsAt.getTime() <= startsAt.getTime())
      throw delegationWindow('endsAt must be after startsAt');
    if (endsAt.getTime() <= now.getTime())
      throw delegationWindow('The delegation must end in the future');
    if (endsAt.getTime() - startsAt.getTime() > MAX_SPAN_MS) {
      throw delegationWindow('A delegation can last at most 365 days');
    }

    return this.tx(actor, async (tx) => {
      const [delegator, delegate] = await Promise.all([
        tx.membership.findFirst({
          where: { id: delegatorId, organizationId: actor.organizationId },
        }),
        tx.membership.findFirst({
          where: { id: body.delegateMembershipId, organizationId: actor.organizationId },
        }),
      ]);
      if (!delegator) throw notFound('Delegator');
      if (!delegate) throw delegateIneligible('The delegate is not a member of this organization');
      if (delegator.status !== 'active')
        throw delegateIneligible('The delegator is not an active member');
      if (delegate.status !== 'active')
        throw delegateIneligible('The delegate is not an active member');
      // The delegate must be someone who could decide anyway: delegation never creates authority.
      const grant = await tx.membershipRoleGrant.findFirst({
        where: {
          organizationId: actor.organizationId,
          membershipId: delegate.id,
          revokedAt: null,
          role: { permissions: { some: { permission: { key: 'approval.decide' } } } },
        },
        select: { id: true },
      });
      if (!grant) throw delegateIneligible('The delegate does not hold approval.decide');

      const created = await tx.approvalDelegation.create({
        data: {
          organizationId: actor.organizationId,
          delegatorMembershipId: delegator.id,
          delegateMembershipId: delegate.id,
          startsAt,
          endsAt,
          resourceTypes: [...new Set(body.resourceTypes)],
          reason: body.reason ?? null,
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'approval.delegation.create',
        resourceType: 'approval_delegation',
        resourceId: created.id,
        summary: {
          after: {
            delegator: delegator.id,
            delegate: delegate.id,
            startsAt: startsAt.toISOString(),
            endsAt: endsAt.toISOString(),
            resourceTypes: created.resourceTypes,
          },
        },
        eventType: APPROVAL_EVENT.DELEGATION_CREATED,
      });
      return toDelegationDto(created, now);
    });
  }

  async revoke(actor: Actor, id: string): Promise<DelegationDto> {
    const now = this.clock.now();
    return this.tx(actor, async (tx) => {
      const delegation = await tx.approvalDelegation.findFirst({
        where: { id, organizationId: actor.organizationId },
      });
      if (!delegation) throw notFound('Delegation');
      const party =
        delegation.delegatorMembershipId === actor.membershipId ||
        delegation.delegateMembershipId === actor.membershipId;
      if (!party && !this.canManageAll(actor)) throw notFound('Delegation');
      if (delegation.revokedAt) {
        throw conflict(APPROVAL_ERROR.DELEGATION_REVOKED, 'The delegation was already revoked');
      }
      const result = await tx.approvalDelegation.updateMany({
        where: { id, organizationId: actor.organizationId, revokedAt: null },
        data: { revokedAt: now, revokedByMembershipId: actor.membershipId },
      });
      if (result.count !== 1) {
        throw conflict(APPROVAL_ERROR.DELEGATION_REVOKED, 'The delegation was already revoked');
      }
      const after = await tx.approvalDelegation.findFirstOrThrow({
        where: { id, organizationId: actor.organizationId },
      });
      await recordChange(tx, actor, {
        operation: 'approval.delegation.revoke',
        resourceType: 'approval_delegation',
        resourceId: id,
        summary: { before: { revoked: false }, after: { revoked: true } },
        eventType: APPROVAL_EVENT.DELEGATION_REVOKED,
      });
      return toDelegationDto(after, now);
    });
  }

  async list(actor: Actor, query: DelegationListQuery): Promise<Page<DelegationDto>> {
    const now = this.clock.now();
    if (query.scope === 'all' && !this.canManageAll(actor)) throw forbidden();
    const cursor = decodeCursor(query.cursor);
    return this.tx(actor, async (tx) => {
      const rows = await tx.approvalDelegation.findMany({
        where: {
          organizationId: actor.organizationId,
          ...(query.scope === 'mine'
            ? {
                OR: [
                  { delegatorMembershipId: actor.membershipId },
                  { delegateMembershipId: actor.membershipId },
                ],
              }
            : {}),
          ...(query.activeOnly
            ? { revokedAt: null, startsAt: { lte: now }, endsAt: { gt: now } }
            : {}),
          AND: [afterCursor(cursor)],
        },
        orderBy: ORDER,
        take: query.limit + 1,
      });
      const page = toPage(rows, query.limit);
      return { items: page.items.map((d) => toDelegationDto(d, now)), nextCursor: page.nextCursor };
    });
  }
}
