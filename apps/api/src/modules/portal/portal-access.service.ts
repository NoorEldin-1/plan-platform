import { portalHold, type PortalHoldDto } from '../procedures/progress.service.js';
import { Injectable } from '@nestjs/common';
import { Prisma, type Tx } from '@plan/database';
import { authorize } from '../organizations/authz.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { conflict, notFound } from '../organizations/errors.js';
import { ApprovalsService } from '../approvals/index.js';
import { InvitationsService } from '../invitations/index.js';
import { projectResource } from '../projects/projects.access.js';
import { ProjectsService } from '../projects/projects.service.js';
import {
  CLIENT_APPROVAL_RESOURCE,
  CLIENT_APPROVAL_TEMPLATE_KEY,
  type ShareableType,
} from './portal.constants.js';
import {
  alreadyGranted,
  clientRoleMissing,
  grantNotActive,
  noRecipients,
  noVersion,
  notAClient,
  notShared,
  revisionUnknown,
  shareNotActive,
  templateUnavailable,
} from './portal.errors.js';
import { PortalEvents } from './portal.events.js';
import type {
  GrantBody,
  InviteClientBody,
  RequestApprovalBody,
  ShareBody,
} from './portal.schemas.js';

export interface ClientGrantDto {
  id: string;
  membershipId: string;
  displayName: string;
  email: string;
  createdAt: string;
  expiresAt: string | null;
}

export interface ClientShareDto {
  id: string;
  resourceType: ShareableType | 'content_version';
  resourceId: string;
  revision: number | null;
  /** 'all' = every client with access to the project; 'named' = only `recipientIds`. */
  audience: 'all' | 'named';
  recipientIds: string[];
  sharedAt: string;
}

export interface ClientAccessOverviewDto {
  grants: ClientGrantDto[];
  /** Client accounts of the organization that have no access to this project yet. */
  eligibleClients: { membershipId: string; displayName: string; email: string }[];
  milestones: { id: string; name: string; dueDate: string; share: ClientShareDto | null }[];
  deliverables: {
    id: string;
    name: string;
    latestRevision: number | null;
    share: ClientShareDto | null;
    approval: { requestId: string; status: string; revision: number } | null;
  }[];
  comments: {
    id: string;
    text: string;
    authorName: string;
    createdAt: string;
    share: ClientShareDto | null;
  }[];
  /** Why deliverables stay hidden from clients for now (delivery procedure, until S8); null when nothing is held. */
  procedureHold: PortalHoldDto | null;
}

const CAPABILITY = 'client.manage_access' as const;
const COMMENT_CANDIDATES = 50;

const toShareDto = (
  s: {
    id: string;
    resourceType: string;
    resourceId: string;
    revision: number | null;
    audience: string;
    sharedAt: Date;
  },
  recipientIds: string[] = [],
): ClientShareDto => ({
  id: s.id,
  resourceType: s.resourceType as ClientShareDto['resourceType'],
  resourceId: s.resourceId,
  revision: s.revision,
  audience: s.audience === 'named' ? 'named' : 'all',
  recipientIds,
  sharedAt: s.sharedAt.toISOString(),
});

const day = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * Staff side of the client portal (task 3.11): who from the client's organization may see a project, and exactly
 * which milestones, deliverable revisions and comments they may see. Everything needs `client.manage_access` on
 * the project; nothing is visible to a client unless it is explicitly shared here.
 */
@Injectable()
export class PortalAccessService {
  constructor(
    private readonly projects: ProjectsService,
    private readonly approvals: ApprovalsService,
    private readonly events: PortalEvents,
    private readonly invitations: InvitationsService,
  ) {}

  // ---- invite a client by e-mail ----------------------------------------------------------------------

  /** Sends a client invitation for this project; accepting it opens the portal on this project. */
  async inviteClient(actor: Actor, projectId: string, body: InviteClientBody) {
    const displayName = await this.projects.run(actor, async (tx) => {
      await this.projects.loadWritable(tx, actor, projectId, CAPABILITY);
      const me = await tx.user.findUnique({
        where: { id: actor.userId },
        select: { displayName: true },
      });
      return me?.displayName ?? '';
    });
    return this.invitations.createClientInvitation({ ...actor, displayName }, projectId, body);
  }

  // ---- overview ---------------------------------------------------------------------------------------

  async overview(actor: Actor, projectId: string): Promise<ClientAccessOverviewDto> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadReadable(tx, actor, projectId);
      authorize(actor.principal, CAPABILITY, projectResource(project));
      const org = actor.organizationId;

      const [grants, shares, milestones, deliverables, comments, eligible] = await Promise.all([
        tx.clientAccessGrant.findMany({
          where: { organizationId: org, projectId, revokedAt: null },
          orderBy: { createdAt: 'asc' },
        }),
        tx.clientShare.findMany({
          where: { organizationId: org, projectId, unsharedAt: null },
        }),
        tx.milestone.findMany({
          where: { organizationId: org, projectId },
          orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        }),
        tx.deliverable.findMany({
          where: { organizationId: org, projectId },
          orderBy: { createdAt: 'asc' },
        }),
        tx.comment.findMany({
          where: { organizationId: org, projectId, deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: COMMENT_CANDIDATES,
        }),
        tx.membership.findMany({
          where: {
            organizationId: org,
            status: 'active',
            grants: {
              some: { role: { key: 'client' } },
              none: { revokedAt: null, role: { key: { not: 'client' } } },
            },
          },
          include: { user: { select: { displayName: true, email: true } } },
        }),
      ]);

      const namedIds = shares.filter((s) => s.audience === 'named').map((s) => s.id);
      const recipientRows = namedIds.length
        ? await tx.clientShareRecipient.findMany({
            where: { organizationId: org, shareId: { in: namedIds } },
            select: { shareId: true, membershipId: true },
          })
        : [];
      const recipientsOf = new Map<string, string[]>();
      for (const r of recipientRows) {
        recipientsOf.set(r.shareId, [...(recipientsOf.get(r.shareId) ?? []), r.membershipId]);
      }

      const granted = new Set(grants.map((g) => g.membershipId));
      const holders = await tx.membership.findMany({
        where: { organizationId: org, id: { in: [...granted] } },
        include: { user: { select: { displayName: true, email: true } } },
      });
      const holderById = new Map(holders.map((m) => [m.id, m]));
      const shareOf = new Map(shares.map((s) => [`${s.resourceType}:${s.resourceId}`, s]));
      const dto = (type: string, id: string): ClientShareDto | null => {
        const s = shareOf.get(`${type}:${id}`);
        return s ? toShareDto(s, (recipientsOf.get(s.id) ?? []).sort()) : null;
      };

      const versions = await tx.deliverableVersion.findMany({
        where: {
          organizationId: org,
          deliverableId: { in: deliverables.map((d) => d.id) },
          file: { deletedAt: null },
        },
        select: { deliverableId: true, versionNo: true },
      });
      const latest = new Map<string, number>();
      for (const v of versions)
        latest.set(v.deliverableId, Math.max(latest.get(v.deliverableId) ?? 0, v.versionNo));

      const requests = await tx.approvalRequest.findMany({
        where: {
          organizationId: org,
          resourceType: CLIENT_APPROVAL_RESOURCE,
          resourceId: { in: deliverables.map((d) => d.id) },
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true, resourceId: true, resourceRevision: true },
      });
      const requestOf = new Map<string, (typeof requests)[number]>();
      for (const r of requests) if (!requestOf.has(r.resourceId)) requestOf.set(r.resourceId, r);

      const authors = await tx.user.findMany({
        where: { id: { in: [...new Set(comments.map((c) => c.authorUserId))] } },
        select: { id: true, displayName: true },
      });
      const authorName = new Map(authors.map((u) => [u.id, u.displayName]));

      return {
        grants: grants.map((g) => ({
          id: g.id,
          membershipId: g.membershipId,
          displayName: holderById.get(g.membershipId)?.user.displayName ?? '',
          email: holderById.get(g.membershipId)?.user.email ?? '',
          createdAt: g.createdAt.toISOString(),
          expiresAt: g.expiresAt ? g.expiresAt.toISOString() : null,
        })),
        procedureHold: await portalHold(tx, org, projectId),
        eligibleClients: eligible
          .filter((m) => !granted.has(m.id))
          .map((m) => ({
            membershipId: m.id,
            displayName: m.user.displayName,
            email: m.user.email,
          })),
        milestones: milestones.map((m) => ({
          id: m.id,
          name: m.name,
          dueDate: day(m.dueDate),
          share: dto('milestone', m.id),
        })),
        deliverables: deliverables.map((d) => {
          const r = requestOf.get(d.id);
          return {
            id: d.id,
            name: d.name,
            latestRevision: latest.get(d.id) ?? null,
            share: dto('deliverable', d.id),
            approval: r
              ? { requestId: r.id, status: r.status, revision: r.resourceRevision }
              : null,
          };
        }),
        comments: comments.map((c) => ({
          id: c.id,
          text: c.bodyText.slice(0, 280),
          authorName: authorName.get(c.authorUserId) ?? '',
          createdAt: c.createdAt.toISOString(),
          share: dto('comment', c.id),
        })),
      };
    });
  }

  // ---- grants -----------------------------------------------------------------------------------------

  async grant(actor: Actor, projectId: string, body: GrantBody): Promise<ClientGrantDto> {
    try {
      return await this.projects.run(actor, async (tx) => {
        const project = await this.projects.loadWritable(tx, actor, projectId, CAPABILITY);
        const org = actor.organizationId;
        const member = await tx.membership.findFirst({
          where: { id: body.membershipId, organizationId: org, status: 'active' },
          include: {
            user: { select: { displayName: true, email: true } },
            grants: { where: { revokedAt: null }, include: { role: { select: { key: true } } } },
          },
        });
        if (!member) throw notFound('Member');
        // Staff never need the portal, and a client account must never hold staff access next to it.
        const everClient = await tx.membershipRoleGrant.count({
          where: { organizationId: org, membershipId: member.id, role: { key: 'client' } },
        });
        if (everClient === 0 || member.grants.some((g) => g.role.key !== 'client')) {
          throw notAClient();
        }
        if (
          await tx.clientAccessGrant.findFirst({
            where: {
              organizationId: org,
              projectId: project.id,
              membershipId: member.id,
              revokedAt: null,
            },
            select: { id: true },
          })
        ) {
          throw alreadyGranted();
        }

        const role = await tx.role.findFirst({ where: { organizationId: org, key: 'client' } });
        if (!role) throw clientRoleMissing();
        // Persistent client marker: an active organization-scope `client` grant keeps this membership a CLIENT
        // principal for as long as it exists, also after its last project access is revoked. The engine ignores
        // client grants at organization scope for permissions, so it grants nothing by itself.
        const marker = await tx.membershipRoleGrant.findFirst({
          where: {
            organizationId: org,
            membershipId: member.id,
            roleId: role.id,
            scopeType: 'organization',
            revokedAt: null,
          },
          select: { id: true },
        });
        if (!marker) {
          await tx.membershipRoleGrant.create({
            data: {
              organizationId: org,
              membershipId: member.id,
              roleId: role.id,
              scopeType: 'organization',
              grantedByMembershipId: actor.membershipId,
            },
          });
        }
        const existingRoleGrant = await tx.membershipRoleGrant.findFirst({
          where: {
            organizationId: org,
            membershipId: member.id,
            roleId: role.id,
            scopeType: 'project',
            scopeId: project.id,
            revokedAt: null,
          },
          select: { id: true },
        });
        const roleGrant =
          existingRoleGrant ??
          (await tx.membershipRoleGrant.create({
            data: {
              organizationId: org,
              membershipId: member.id,
              roleId: role.id,
              scopeType: 'project',
              scopeId: project.id,
              grantedByMembershipId: actor.membershipId,
            },
            select: { id: true },
          }));
        const created = await tx.clientAccessGrant.create({
          data: {
            organizationId: org,
            projectId: project.id,
            membershipId: member.id,
            // Only a role grant created here is withdrawn again on revocation.
            roleGrantId: existingRoleGrant ? null : roleGrant.id,
            grantedByMembershipId: actor.membershipId,
            expiresAt: body.expiresAt ?? null,
          },
        });
        await recordChange(tx, actor, {
          operation: 'client.access.grant',
          resourceType: 'client_access_grant',
          resourceId: created.id,
          summary: {
            projectId: project.id,
            membershipId: member.id,
            expiresAt: body.expiresAt?.toISOString() ?? null,
          },
        });
        this.events.changed(tx, org, project.id, 'access');
        return {
          id: created.id,
          membershipId: member.id,
          displayName: member.user.displayName,
          email: member.user.email,
          createdAt: created.createdAt.toISOString(),
          expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
        };
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw alreadyGranted();
      throw e;
    }
  }

  async revoke(actor: Actor, projectId: string, grantId: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadWritable(tx, actor, projectId, CAPABILITY, {
        allowArchived: true,
      });
      const org = actor.organizationId;
      const grant = await tx.clientAccessGrant.findFirst({
        where: { id: grantId, organizationId: org, projectId: project.id },
      });
      if (!grant) throw notFound('Client access');
      if (grant.revokedAt) throw grantNotActive();
      const now = new Date();
      // Guarded update: two concurrent revocations cannot both succeed.
      const done = await tx.clientAccessGrant.updateMany({
        where: { id: grant.id, organizationId: org, revokedAt: null },
        data: { revokedAt: now, revokedByMembershipId: actor.membershipId },
      });
      if (done.count !== 1) throw grantNotActive();
      if (grant.roleGrantId) {
        await tx.membershipRoleGrant.updateMany({
          where: { id: grant.roleGrantId, organizationId: org, revokedAt: null },
          data: { revokedAt: now },
        });
      }
      const holder = await tx.membership.findFirst({
        where: { id: grant.membershipId, organizationId: org },
        select: { userId: true },
      });
      await recordChange(tx, actor, {
        operation: 'client.access.revoke',
        resourceType: 'client_access_grant',
        resourceId: grant.id,
        summary: { projectId: project.id, membershipId: grant.membershipId },
      });
      this.events.changed(tx, org, project.id, 'access');
      if (holder) this.events.revoked(tx, org, project.id, holder.userId);
    });
  }

  // ---- shares -----------------------------------------------------------------------------------------

  async share(actor: Actor, projectId: string, body: ShareBody): Promise<ClientShareDto> {
    try {
      return await this.projects.run(actor, async (tx) => {
        const project = await this.projects.loadWritable(tx, actor, projectId, CAPABILITY);
        const org = actor.organizationId;
        const revision = await this.checkTarget(tx, actor, project.id, body);

        const recipientIds =
          body.audience === 'named' ? [...new Set(body.membershipIds ?? [])].sort() : [];
        if (recipientIds.length > 0) {
          const granted = await this.grantedMembers(tx, org, project.id);
          if (recipientIds.some((m) => !granted.includes(m))) throw notFound('Client');
        }

        const active = await tx.clientShare.findFirst({
          where: {
            organizationId: org,
            resourceType: body.resourceType,
            resourceId: body.resourceId,
            unsharedAt: null,
          },
        });
        if (active) {
          const current =
            active.audience === 'named'
              ? (
                  await tx.clientShareRecipient.findMany({
                    where: { organizationId: org, shareId: active.id },
                    select: { membershipId: true },
                  })
                )
                  .map((r) => r.membershipId)
                  .sort()
              : [];
          if (
            active.revision === revision &&
            active.audience === body.audience &&
            current.join() === recipientIds.join()
          ) {
            return toShareDto(active, current);
          }
          // A different revision or audience replaces the shared one: what a client may decide on moves with it.
          await this.close(tx, actor, active.id);
          if (body.resourceType === 'deliverable') {
            await this.cancelPending(
              tx,
              actor,
              body.resourceId,
              'The shared revision or audience changed',
            );
          }
        }
        const created = await tx.clientShare.create({
          data: {
            organizationId: org,
            projectId: project.id,
            resourceType: body.resourceType,
            resourceId: body.resourceId,
            revision,
            audience: body.audience,
            sharedByMembershipId: actor.membershipId,
          },
        });
        if (recipientIds.length > 0) {
          await tx.clientShareRecipient.createMany({
            data: recipientIds.map((membershipId) => ({
              organizationId: org,
              shareId: created.id,
              membershipId,
            })),
          });
        }
        await recordChange(tx, actor, {
          operation: 'client.share.create',
          resourceType: body.resourceType,
          resourceId: body.resourceId,
          summary: {
            projectId: project.id,
            shareId: created.id,
            revision,
            audience: body.audience,
            recipientIds,
          },
        });
        this.events.changed(tx, org, project.id, 'share');
        return toShareDto(created, recipientIds);
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        throw conflict(
          'SHARE_CONFLICT',
          'The item was shared at the same moment; reload and retry',
        );
      }
      throw e;
    }
  }

  async unshare(actor: Actor, projectId: string, shareId: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadWritable(tx, actor, projectId, CAPABILITY, {
        allowArchived: true,
      });
      const share = await tx.clientShare.findFirst({
        where: { id: shareId, organizationId: actor.organizationId, projectId: project.id },
      });
      if (!share) throw notFound('Share');
      if (share.unsharedAt) throw shareNotActive();
      await this.close(tx, actor, share.id);
      if (share.resourceType === 'deliverable') {
        await this.cancelPending(
          tx,
          actor,
          share.resourceId,
          'The deliverable is no longer shared',
        );
      }
      await recordChange(tx, actor, {
        operation: 'client.share.remove',
        resourceType: share.resourceType,
        resourceId: share.resourceId,
        summary: { projectId: project.id, shareId: share.id },
      });
      this.events.changed(tx, actor.organizationId, project.id, 'share');
    });
  }

  // ---- ask the client to decide -----------------------------------------------------------------------

  /** Opens an approval request for the client(s) on the revision that is shared right now. */
  async requestApproval(
    actor: Actor,
    projectId: string,
    body: RequestApprovalBody,
  ): Promise<{ requestId: string; status: string; revision: number }> {
    const prepare = (): Promise<{ revision: number; approvers: string[] }> =>
      this.prepareApproval(actor, projectId, body.deliverableId);
    // Two first requests at the same moment race to create the template: the loser simply runs again.
    const { revision, approvers } = await prepare().catch((e: unknown) =>
      isUniqueViolation(e) ? prepare() : Promise.reject(e),
    );
    // The approvers are exactly the clients this share is addressed to (never "everyone holding the client role"),
    // and there is no staff exception route on this step: if no client can decide, the request is refused.
    const definition = {
      steps: [
        {
          key: 'client',
          name: 'Client approval',
          approvers: approvers.map((membershipId) => ({ type: 'person', membershipId })),
          rule: { mode: 'any' },
        },
      ],
      exceptionOwner: { type: 'person', membershipId: approvers[0]! },
      separationOfDuties: true,
    };
    // The resource hook re-reads the share: the revision must still be the shared one when the request is created.
    const request = await this.approvals.submitTrusted(
      actor,
      {
        templateKey: CLIENT_APPROVAL_TEMPLATE_KEY,
        resourceType: CLIENT_APPROVAL_RESOURCE,
        resourceId: body.deliverableId,
        resourceRevision: revision,
      },
      { definition },
    );
    await this.projects.run(actor, async (tx) => {
      this.events.changed(tx, actor.organizationId, projectId, 'approval');
    });
    return { requestId: request.id, status: request.status, revision };
  }

  private prepareApproval(
    actor: Actor,
    projectId: string,
    deliverableId: string,
  ): Promise<{ revision: number; approvers: string[] }> {
    return this.projects.run(actor, async (tx) => {
      const project = await this.projects.loadWritable(tx, actor, projectId, CAPABILITY);
      const share = await tx.clientShare.findFirst({
        where: {
          organizationId: actor.organizationId,
          projectId: project.id,
          resourceType: 'deliverable',
          resourceId: deliverableId,
          unsharedAt: null,
        },
      });
      if (!share || share.revision === null) throw notShared();
      await this.ensureTemplate(tx, actor);
      const granted = await this.grantedMembers(tx, actor.organizationId, project.id);
      let approvers = granted;
      if (share.audience === 'named') {
        const named = await tx.clientShareRecipient.findMany({
          where: { organizationId: actor.organizationId, shareId: share.id },
          select: { membershipId: true },
        });
        const set = new Set(named.map((r) => r.membershipId));
        approvers = granted.filter((m) => set.has(m));
      }
      // Only active client members can ever decide.
      const active = await tx.membership.findMany({
        where: { organizationId: actor.organizationId, id: { in: approvers }, status: 'active' },
        select: { id: true },
      });
      approvers = active.map((m) => m.id).sort();
      if (approvers.length === 0) throw noRecipients();
      return { revision: share.revision, approvers };
    });
  }

  /** Memberships with an active, unexpired access grant on the project (the only valid share recipients). */
  private async grantedMembers(tx: Tx, org: string, projectId: string): Promise<string[]> {
    const now = new Date();
    const rows = await tx.clientAccessGrant.findMany({
      where: {
        organizationId: org,
        projectId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: { membershipId: true },
    });
    return [...new Set(rows.map((r) => r.membershipId))];
  }

  // ---- helpers ----------------------------------------------------------------------------------------

  /** The target must be IN the project; returns the revision to record (deliverables) or null. */
  private async checkTarget(
    tx: Tx,
    actor: Actor,
    projectId: string,
    body: ShareBody,
  ): Promise<number | null> {
    const org = actor.organizationId;
    if (body.resourceType === 'milestone') {
      const row = await tx.milestone.findFirst({
        where: { id: body.resourceId, organizationId: org, projectId },
        select: { id: true },
      });
      if (!row) throw notFound('Milestone');
      return null;
    }
    if (body.resourceType === 'comment') {
      const row = await tx.comment.findFirst({
        where: { id: body.resourceId, organizationId: org, projectId, deletedAt: null },
        select: { id: true },
      });
      if (!row) throw notFound('Comment');
      return null;
    }
    const deliverable = await tx.deliverable.findFirst({
      where: { id: body.resourceId, organizationId: org, projectId },
      select: { id: true },
    });
    if (!deliverable) throw notFound('Deliverable');
    const top = await tx.deliverableVersion.findFirst({
      where: { organizationId: org, deliverableId: deliverable.id, file: { deletedAt: null } },
      orderBy: { versionNo: 'desc' },
      select: { versionNo: true },
    });
    if (!top) throw noVersion();
    if (body.revision === undefined) return top.versionNo;
    const wanted = await tx.deliverableVersion.findFirst({
      where: {
        organizationId: org,
        deliverableId: deliverable.id,
        versionNo: body.revision,
        file: { deletedAt: null },
      },
      select: { id: true },
    });
    if (!wanted) throw revisionUnknown();
    return body.revision;
  }

  private async close(tx: Tx, actor: Actor, shareId: string): Promise<void> {
    const done = await tx.clientShare.updateMany({
      where: { id: shareId, organizationId: actor.organizationId, unsharedAt: null },
      data: { unsharedAt: new Date(), unsharedByMembershipId: actor.membershipId },
    });
    if (done.count !== 1) throw shareNotActive();
  }

  /** Pending client approvals about a deliverable end with the share they were made for. */
  private async cancelPending(
    tx: Tx,
    actor: Actor,
    deliverableId: string,
    reason: string,
  ): Promise<void> {
    const pending = await tx.approvalRequest.findMany({
      where: {
        organizationId: actor.organizationId,
        resourceType: CLIENT_APPROVAL_RESOURCE,
        resourceId: deliverableId,
        status: 'pending',
      },
      select: { id: true },
    });
    for (const r of pending) await this.approvals.cancelInTx(tx, actor, r.id, reason);
  }

  /**
   * The organization's built-in template record for client decisions. Its definition is NEVER used to resolve
   * approvers: every request carries its own definition naming the recipient clients (see `requestApproval`), and
   * the public approvals API cannot submit this resource type at all.
   */
  private async ensureTemplate(tx: Tx, actor: Actor): Promise<void> {
    const org = actor.organizationId;
    const existing = await tx.approvalTemplate.findFirst({
      where: { organizationId: org, key: CLIENT_APPROVAL_TEMPLATE_KEY },
    });
    if (existing) {
      if (existing.archivedAt || existing.resourceType !== CLIENT_APPROVAL_RESOURCE) {
        throw templateUnavailable();
      }
      return;
    }
    const definition = {
      steps: [
        {
          key: 'client',
          name: 'Client approval',
          approvers: [{ type: 'role', roleKey: 'client' }],
          rule: { mode: 'any' },
        },
      ],
      exceptionOwner: { type: 'role', roleKey: 'owner' },
      separationOfDuties: true,
    };
    const template = await tx.approvalTemplate.create({
      data: {
        organizationId: org,
        key: CLIENT_APPROVAL_TEMPLATE_KEY,
        name: 'Client approval',
        resourceType: CLIENT_APPROVAL_RESOURCE,
        latestVersion: 1,
        createdByMembershipId: actor.membershipId,
      },
    });
    await tx.approvalTemplateVersion.create({
      data: {
        organizationId: org,
        templateId: template.id,
        version: 1,
        definition: definition as unknown as Prisma.InputJsonValue,
        createdByMembershipId: actor.membershipId,
      },
    });
  }
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}
