import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Principal } from '@plan/permissions';
import { ApprovalsService } from '../approvals/index.js';
import type { Actor } from '../organizations/actor.js';
import {
  explicitMembershipResolver,
  type ClientApproverResolver,
  type ClientRecipientsChanged,
  type ClientRequestEnded,
  type ClientRequestOpened,
} from '../content/approvals/index.js';
import { CONTENT_SHARE_TYPE } from './portal.constants.js';

/**
 * Active members of the organization that are CLIENT accounts: they once held the `client` role and hold nothing
 * but the client role now (a member with any staff role is never treated as a client, whatever the list says).
 */
export async function activeClientMemberships(
  tx: Tx,
  organizationId: string,
  membershipIds: readonly string[],
): Promise<string[]> {
  const ids = [...new Set(membershipIds)];
  if (ids.length === 0) return [];
  const rows = await tx.membership.findMany({
    where: {
      organizationId,
      status: 'active',
      id: { in: ids },
      grants: {
        some: { revokedAt: null, role: { key: 'client' } },
        none: { revokedAt: null, role: { key: { not: 'client' } } },
      },
    },
    select: { id: true },
  });
  return rows.map((r) => r.id).sort();
}

/**
 * The client approvers of a content post (task 3.3b): the NAMED client recipients of the brand's approval settings
 * that are active client accounts. Nothing is derived from "everyone with the client role": a client only ever
 * decides on what was explicitly addressed to them. Internal members with `approval.decide` named in the same list
 * keep working through the default resolver (they decide through the staff approvals API, never the portal).
 *
 * Deterministic and repeatable (the content module asks again when the request freezes its data).
 */
@Injectable()
export class PortalContentApprovers implements ClientApproverResolver {
  constructor(private readonly approvals: ApprovalsService) {}

  async resolve(tx: Tx, ctx: Parameters<ClientApproverResolver['resolve']>[1]): Promise<string[]> {
    const [clients, staff] = await Promise.all([
      activeClientMemberships(tx, ctx.organizationId, ctx.recipientIds),
      explicitMembershipResolver.resolve(tx, ctx),
    ]);
    return [...new Set([...clients, ...staff])].sort();
  }

  async invalidRecipients(
    tx: Tx,
    ctx: Parameters<ClientApproverResolver['invalidRecipients']>[1],
  ): Promise<string[]> {
    const wanted = [...new Set(ctx.recipientIds)];
    if (wanted.length === 0) return [];
    const ok = new Set(await this.resolve(tx, { ...ctx, postId: '', versionId: '' }));
    return wanted.filter((id) => !ok.has(id));
  }

  /** Shares the frozen version with exactly the client approvers named in the request (never anyone else). */
  async onRequestOpened(tx: Tx, ctx: ClientRequestOpened): Promise<void> {
    const clients = await activeClientMemberships(tx, ctx.organizationId, ctx.clientApproverIds);
    if (clients.length === 0) return;
    // A version is up for approval once; a share left over from an earlier round is replaced, never reused.
    await this.close(tx, ctx.organizationId, ctx.versionId, ctx.actorMembershipId);
    const share = await tx.clientShare.create({
      data: {
        organizationId: ctx.organizationId,
        projectId: null,
        resourceType: CONTENT_SHARE_TYPE,
        resourceId: ctx.versionId,
        revision: ctx.versionNo,
        audience: 'named',
        sharedByMembershipId: ctx.actorMembershipId,
      },
    });
    await tx.clientShareRecipient.createMany({
      data: clients.map((membershipId) => ({
        organizationId: ctx.organizationId,
        shareId: share.id,
        membershipId,
      })),
    });
  }

  /** A withdrawn or superseded request takes its version away from the clients. */
  async onRequestEnded(tx: Tx, ctx: ClientRequestEnded): Promise<void> {
    if (ctx.reason === 'unshared') {
      // staff took the version away: the clients also leave the open client step (the engine re-evaluates it)
      const share = await tx.clientShare.findFirst({
        where: {
          organizationId: ctx.organizationId,
          resourceType: CONTENT_SHARE_TYPE,
          resourceId: ctx.versionId,
          unsharedAt: null,
        },
        select: { id: true },
      });
      const recipients = share
        ? await tx.clientShareRecipient.findMany({
            where: { organizationId: ctx.organizationId, shareId: share.id },
            select: { membershipId: true },
          })
        : [];
      await this.close(tx, ctx.organizationId, ctx.versionId, ctx.actorMembershipId);
      await this.withdraw(
        tx,
        ctx.organizationId,
        ctx.versionId,
        recipients.map((r) => r.membershipId),
        ctx.actorMembershipId,
        'Client access was removed',
      );
      return;
    }
    await this.close(tx, ctx.organizationId, ctx.versionId, ctx.actorMembershipId);
  }

  /**
   * The brand's named clients changed: a share that names someone no longer named is replaced by one addressed to
   * the remaining clients only (none left = no share). Runs in the settings transaction.
   */
  async onRecipientsChanged(tx: Tx, ctx: ClientRecipientsChanged): Promise<void> {
    const shares = await tx.$queryRaw<{ id: string; resource_id: string; revision: number }[]>`
      SELECT s.id, s.resource_id, s.revision
        FROM client_shares s
        JOIN content_versions v ON v.organization_id = s.organization_id AND v.id = s.resource_id
        JOIN content_posts p ON p.organization_id = v.organization_id AND p.id = v.post_id
       WHERE s.organization_id = ${ctx.organizationId}::uuid
         AND s.resource_type = ${CONTENT_SHARE_TYPE}
         AND s.unshared_at IS NULL
         AND p.brand_id = ${ctx.brandId}::uuid`;
    const named = new Set(ctx.recipientIds);
    for (const share of shares) {
      const recipients = (
        await tx.clientShareRecipient.findMany({
          where: { organizationId: ctx.organizationId, shareId: share.id },
          select: { membershipId: true },
        })
      ).map((r) => r.membershipId);
      const keep = recipients.filter((m) => named.has(m));
      if (keep.length === recipients.length) continue;
      await this.close(tx, ctx.organizationId, share.resource_id, ctx.actorMembershipId);
      await this.withdraw(
        tx,
        ctx.organizationId,
        share.resource_id,
        recipients.filter((m) => !named.has(m)),
        ctx.actorMembershipId,
        'Client is no longer a recipient',
      );
      if (keep.length === 0) continue;
      // The withdrawal may have completed the client step and decided the request (its outcome hook already ended
      // the share): a decided request is never shared again.
      const stillOpen = await tx.approvalRequest.count({
        where: {
          organizationId: ctx.organizationId,
          resourceType: 'content_post',
          status: 'pending',
          data: { path: ['versionId'], equals: share.resource_id },
        },
      });
      if (stillOpen === 0) continue;
      const created = await tx.clientShare.create({
        data: {
          organizationId: ctx.organizationId,
          projectId: null,
          resourceType: CONTENT_SHARE_TYPE,
          resourceId: share.resource_id,
          revision: share.revision,
          audience: 'named',
          sharedByMembershipId: ctx.actorMembershipId,
        },
      });
      await tx.clientShareRecipient.createMany({
        data: keep.map((membershipId) => ({
          organizationId: ctx.organizationId,
          shareId: created.id,
          membershipId,
        })),
      });
    }
  }

  /** A suspended member leaves every open client step of content approvals (re-evaluated through the engine). */
  async onMemberSuspended(tx: Tx, actor: Actor, membershipId: string): Promise<void> {
    const rows = await tx.approvalStepApprover.findMany({
      where: {
        organizationId: actor.organizationId,
        membershipId,
        status: 'pending',
        step: { stepKey: 'client', status: 'active' },
        request: { resourceType: 'content_post', status: 'pending' },
      },
      select: { requestId: true },
    });
    for (const r of rows)
      await this.approvals.withdrawApproverInTx(
        tx,
        actor,
        r.requestId,
        membershipId,
        'The member was suspended',
        { resourceType: 'content_post', stepKey: 'client' },
      );
  }

  /** Removes clients from the open client step of the request about this version (through the engine). */
  private async withdraw(
    tx: Tx,
    organizationId: string,
    versionId: string,
    membershipIds: readonly string[],
    byMembershipId: string,
    reason: string,
  ): Promise<void> {
    if (membershipIds.length === 0) return;
    const requests = await tx.approvalRequest.findMany({
      where: {
        organizationId,
        resourceType: 'content_post',
        status: 'pending',
        data: { path: ['versionId'], equals: versionId },
      },
      select: { id: true },
    });
    if (requests.length === 0) return;
    const m = await tx.membership.findFirstOrThrow({
      where: { id: byMembershipId, organizationId },
      select: { userId: true },
    });
    const principal: Principal = {
      userId: m.userId,
      organizationId,
      membershipId: byMembershipId,
      status: 'active',
      membershipType: 'internal',
      grants: [],
    };
    const actor: Actor = {
      userId: m.userId,
      organizationId,
      membershipId: byMembershipId,
      principal,
    };
    for (const r of requests)
      for (const id of membershipIds)
        await this.approvals.withdrawApproverInTx(tx, actor, r.id, id, reason, {
          resourceType: 'content_post',
          stepKey: 'client',
        });
  }

  private async close(
    tx: Tx,
    organizationId: string,
    versionId: string,
    byMembershipId: string,
  ): Promise<void> {
    await tx.clientShare.updateMany({
      where: {
        organizationId,
        resourceType: CONTENT_SHARE_TYPE,
        resourceId: versionId,
        unsharedAt: null,
      },
      data: { unsharedAt: new Date(), unsharedByMembershipId: byMembershipId },
    });
  }
}
