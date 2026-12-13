import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import {
  explicitMembershipResolver,
  type ClientApproverResolver,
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
        some: { role: { key: 'client' } },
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
    await this.close(tx, ctx.organizationId, ctx.versionId, ctx.actorMembershipId);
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
