import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient, type Tx } from '@plan/database';
import { can, type Principal } from '@plan/permissions';
import { flushAfterCommit } from '../../database/after-commit.js';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { conflict, notFound } from '../organizations/errors.js';
import { ApprovalsService } from '../approvals/index.js';
import { FilesService, type DownloadDto } from '../files/index.js';
import { CLIENT_APPROVAL_RESOURCE } from './portal.constants.js';
import { PortalEvents } from './portal.events.js';
import { portalHiddenProjects, portalHold } from '../procedures/progress.service.js';
import type { ClientDecisionBody } from './portal.schemas.js';

type ClientShare = Awaited<ReturnType<Tx['clientShare']['findFirstOrThrow']>>;

export interface PortalProjectSummaryDto {
  id: string;
  title: string;
  titleAr: string | null;
  status: string;
  startDate: string;
  targetDate: string;
  pendingApprovals: number;
}

export interface PortalDecisionDto {
  decision: 'approve' | 'reject' | 'request_changes';
  reason: string | null;
  decidedAt: string;
}

export interface PortalApprovalStateDto {
  requestId: string;
  status: string;
  /** The revision the request froze. */
  revision: number;
  /** True while that revision is the one currently shared (an older request can no longer be decided). */
  current: boolean;
  canDecide: boolean;
  myDecision: PortalDecisionDto | null;
}

export interface PortalDeliverableDto {
  id: string;
  name: string;
  nameAr: string | null;
  dueDate: string | null;
  status: string;
  /** Only set when that milestone is shared as well. */
  milestoneId: string | null;
  /** The shared revision: the only one the client can see, download or decide on. */
  revision: number;
  file: { name: string; mimeType: string; sizeBytes: number; downloadable: boolean } | null;
  approval: PortalApprovalStateDto | null;
}

export interface PortalProjectDto {
  project: {
    id: string;
    title: string;
    titleAr: string | null;
    status: string;
    startDate: string;
    targetDate: string;
  };
  milestones: {
    id: string;
    name: string;
    nameAr: string | null;
    dueDate: string;
    status: string;
    achievedAt: string | null;
  }[];
  deliverables: PortalDeliverableDto[];
  comments: { id: string; authorName: string; text: string; createdAt: string }[];
  /** The project's delivery procedure still holds its work back from clients (until the quality check passes). */
  workHidden: boolean;
}

export interface PortalApprovalItemDto extends PortalApprovalStateDto {
  requestedAt: string;
  project: { id: string; title: string; titleAr: string | null };
  deliverable: { id: string; name: string; nameAr: string | null };
}

const LIST_LIMIT = 200;
const day = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * The client's view (task 3.11), under `/portal/*`. EVERY read starts from the client's own active, unexpired
 * access grant for the project; inside it, a record exists for the client only when staff shared it explicitly
 * (an active `client_shares` row). Anything else is a plain 404, indistinguishable from "does not exist".
 * Nothing here ever reads a project/task/comment/file by id alone.
 */
@Injectable()
export class PortalService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly approvals: ApprovalsService,
    private readonly files: FilesService,
    private readonly events: PortalEvents,
  ) {}

  private async run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
    await flushAfterCommit(last); // only a committed transaction gets here
    return result;
  }

  // ---- access ---------------------------------------------------------------------------------------------

  /** Projects the client may open right now: active, unexpired grant AND the permission engine's agreement. */
  private async accessibleProjectIds(tx: Tx, actor: Actor): Promise<string[]> {
    if (actor.principal.membershipType !== 'client') return [];
    const now = new Date();
    const grants = await tx.clientAccessGrant.findMany({
      where: {
        organizationId: actor.organizationId,
        membershipId: actor.membershipId,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      select: { projectId: true },
    });
    const live = await tx.project.findMany({
      where: {
        organizationId: actor.organizationId,
        id: { in: grants.map((g) => g.projectId) },
        deletedAt: null,
      },
      select: { id: true },
    });
    return live
      .map((p) => p.id)
      .filter((id) => portalAllowed(actor.principal, actor.organizationId, id));
  }

  /**
   * The active shares THIS client may see: addressed to everyone with access to the project, or naming this
   * client. A share addressed to someone else is simply not there.
   */
  private async visibleShares(
    tx: Tx,
    actor: Actor,
    where: Prisma.ClientShareWhereInput,
  ): Promise<ClientShare[]> {
    const rows = await tx.clientShare.findMany({
      where: { organizationId: actor.organizationId, unsharedAt: null, ...where },
      orderBy: { sharedAt: 'asc' },
    });
    const named = rows.filter((s) => s.audience === 'named').map((s) => s.id);
    if (named.length === 0) return this.withoutHiddenDeliverables(tx, actor, rows);
    const mine = new Set(
      (
        await tx.clientShareRecipient.findMany({
          where: {
            organizationId: actor.organizationId,
            shareId: { in: named },
            membershipId: actor.membershipId,
          },
          select: { shareId: true },
        })
      ).map((r) => r.shareId),
    );
    return this.withoutHiddenDeliverables(
      tx,
      actor,
      rows.filter((s) => s.audience !== 'named' || mine.has(s.id)),
    );
  }

  /** Delivery procedure (v1.2): deliverables stay hidden from clients until the procedure allows (S8 done). */
  private async withoutHiddenDeliverables(
    tx: Tx,
    actor: Actor,
    rows: ClientShare[],
  ): Promise<ClientShare[]> {
    const projects = rows.flatMap((s) =>
      s.resourceType === 'deliverable' && s.projectId ? [s.projectId] : [],
    );
    if (projects.length === 0) return rows;
    const hidden = await portalHiddenProjects(tx, actor.organizationId, projects);
    if (hidden.size === 0) return rows;
    return rows.filter(
      (s) => s.resourceType !== 'deliverable' || !s.projectId || !hidden.has(s.projectId),
    );
  }

  private async requireProject(tx: Tx, actor: Actor, projectId: string) {
    const allowed = await this.accessibleProjectIds(tx, actor);
    if (!allowed.includes(projectId)) throw notFound('Project');
    const project = await tx.project.findFirst({
      where: { id: projectId, organizationId: actor.organizationId },
      select: {
        id: true,
        title: true,
        titleAr: true,
        status: true,
        startDate: true,
        targetDate: true,
      },
    });
    if (!project) throw notFound('Project');
    return project;
  }

  /** Realtime: may this user listen to this project's portal feed? Fails closed. */
  async canSubscribe(ctx: {
    userId: string;
    organizationId: string;
    membershipId: string;
    principal: Principal;
    resourceId: string;
  }): Promise<boolean> {
    try {
      return await this.run(
        {
          userId: ctx.userId,
          organizationId: ctx.organizationId,
          membershipId: ctx.membershipId,
          principal: ctx.principal,
        },
        async (tx) =>
          (
            await this.accessibleProjectIds(tx, {
              userId: ctx.userId,
              organizationId: ctx.organizationId,
              membershipId: ctx.membershipId,
              principal: ctx.principal,
            })
          ).includes(ctx.resourceId),
      );
    } catch {
      return false;
    }
  }

  // ---- reads ----------------------------------------------------------------------------------------------

  async listProjects(actor: Actor): Promise<{ items: PortalProjectSummaryDto[] }> {
    return this.run(actor, async (tx) => {
      const ids = await this.accessibleProjectIds(tx, actor);
      if (ids.length === 0) return { items: [] };
      const projects = await tx.project.findMany({
        where: { organizationId: actor.organizationId, id: { in: ids } },
        orderBy: [{ title: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          title: true,
          titleAr: true,
          status: true,
          startDate: true,
          targetDate: true,
        },
      });
      const pending = (await this.listApprovalItems(tx, actor)).filter((a) => a.canDecide);
      return {
        items: projects.map((p) => ({
          id: p.id,
          title: p.title,
          titleAr: p.titleAr,
          status: p.status,
          startDate: day(p.startDate),
          targetDate: day(p.targetDate),
          pendingApprovals: pending.filter((a) => a.project.id === p.id).length,
        })),
      };
    });
  }

  async getProject(actor: Actor, projectId: string): Promise<PortalProjectDto> {
    return this.run(actor, async (tx) => {
      const project = await this.requireProject(tx, actor, projectId);
      const org = actor.organizationId;
      const shares = await this.visibleShares(tx, actor, { projectId });
      const idsOf = (type: string): string[] =>
        shares.filter((s) => s.resourceType === type).map((s) => s.resourceId);
      const revisionOf = new Map(
        shares
          .filter((s) => s.resourceType === 'deliverable')
          .map((s) => [s.resourceId, s.revision]),
      );

      const [milestones, deliverables, comments] = await Promise.all([
        tx.milestone.findMany({
          where: { organizationId: org, projectId, id: { in: idsOf('milestone') } },
          orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        }),
        tx.deliverable.findMany({
          where: { organizationId: org, projectId, id: { in: idsOf('deliverable') } },
          orderBy: { createdAt: 'asc' },
        }),
        tx.comment.findMany({
          where: { organizationId: org, projectId, deletedAt: null, id: { in: idsOf('comment') } },
          orderBy: { createdAt: 'asc' },
        }),
      ]);
      const sharedMilestones = new Set(milestones.map((m) => m.id));
      const versions = deliverables.length
        ? await tx.deliverableVersion.findMany({
            where: {
              organizationId: org,
              OR: deliverables.map((d) => ({
                deliverableId: d.id,
                versionNo: revisionOf.get(d.id) ?? -1,
              })),
            },
            include: { file: true },
          })
        : [];
      const versionOf = new Map(versions.map((v) => [v.deliverableId, v]));
      const approvals = await this.approvalStates(
        tx,
        actor,
        new Map(deliverables.map((d) => [d.id, revisionOf.get(d.id) ?? -1])),
      );
      const authors = await tx.user.findMany({
        where: { id: { in: [...new Set(comments.map((c) => c.authorUserId))] } },
        select: { id: true, displayName: true },
      });
      const authorName = new Map(authors.map((u) => [u.id, u.displayName]));
      const workHidden = (await portalHold(tx, org, projectId)) !== null;

      return {
        workHidden,
        project: {
          id: project.id,
          title: project.title,
          titleAr: project.titleAr,
          status: project.status,
          startDate: day(project.startDate),
          targetDate: day(project.targetDate),
        },
        milestones: milestones.map((m) => ({
          id: m.id,
          name: m.name,
          nameAr: m.nameAr,
          dueDate: day(m.dueDate),
          status: m.status,
          achievedAt: m.achievedAt ? m.achievedAt.toISOString() : null,
        })),
        deliverables: deliverables.map((d) => {
          const version = versionOf.get(d.id);
          return {
            id: d.id,
            name: d.name,
            nameAr: d.nameAr,
            dueDate: d.dueDate ? day(d.dueDate) : null,
            status: d.status,
            milestoneId:
              d.milestoneId && sharedMilestones.has(d.milestoneId) ? d.milestoneId : null,
            revision: revisionOf.get(d.id) ?? 0,
            file: version
              ? {
                  name: version.file.fileName,
                  mimeType: version.file.detectedMime ?? version.file.declaredMime,
                  sizeBytes: Number(version.file.sizeBytes),
                  downloadable: version.file.status === 'clean',
                }
              : null,
            approval: approvals.get(d.id) ?? null,
          };
        }),
        comments: comments.map((c) => ({
          id: c.id,
          authorName: authorName.get(c.authorUserId) ?? '',
          text: c.bodyText,
          createdAt: c.createdAt.toISOString(),
        })),
      };
    });
  }

  async listApprovals(actor: Actor): Promise<{ items: PortalApprovalItemDto[] }> {
    return this.run(actor, async (tx) => ({ items: await this.listApprovalItems(tx, actor) }));
  }

  /** Requests assigned to this client, for deliverables that are shared right now, inside accessible projects. */
  private async listApprovalItems(tx: Tx, actor: Actor): Promise<PortalApprovalItemDto[]> {
    const org = actor.organizationId;
    const allowed = new Set(await this.accessibleProjectIds(tx, actor));
    if (allowed.size === 0) return [];
    const shares = await this.visibleShares(tx, actor, {
      resourceType: 'deliverable',
      projectId: { in: [...allowed] },
    });
    if (shares.length === 0) return [];
    const byDeliverable = new Map(shares.map((s) => [s.resourceId, s]));
    const states = await this.approvalStates(
      tx,
      actor,
      new Map(shares.map((s) => [s.resourceId, s.revision ?? -1])),
    );
    if (states.size === 0) return [];
    const ids = [...states.keys()];
    const [deliverables, projects, requests] = await Promise.all([
      tx.deliverable.findMany({
        where: { organizationId: org, id: { in: ids } },
        select: { id: true, name: true, nameAr: true },
      }),
      tx.project.findMany({
        where: { organizationId: org, id: { in: [...allowed] } },
        select: { id: true, title: true, titleAr: true },
      }),
      tx.approvalRequest.findMany({
        where: { organizationId: org, id: { in: [...states.values()].map((s) => s.requestId) } },
        select: { id: true, createdAt: true },
      }),
    ]);
    const deliverableOf = new Map(deliverables.map((d) => [d.id, d]));
    const projectOf = new Map(projects.map((p) => [p.id, p]));
    const requestedAt = new Map(requests.map((r) => [r.id, r.createdAt]));
    const items: PortalApprovalItemDto[] = [];
    for (const [deliverableId, state] of states) {
      const share = byDeliverable.get(deliverableId);
      const d = deliverableOf.get(deliverableId);
      const p = share?.projectId ? projectOf.get(share.projectId) : undefined;
      if (!share || !d || !p) continue;
      items.push({
        ...state,
        requestedAt: (requestedAt.get(state.requestId) ?? new Date(0)).toISOString(),
        project: { id: p.id, title: p.title, titleAr: p.titleAr },
        deliverable: { id: d.id, name: d.name, nameAr: d.nameAr },
      });
    }
    return items.sort((a, b) => b.requestedAt.localeCompare(a.requestedAt)).slice(0, LIST_LIMIT);
  }

  /**
   * The latest request of each shared deliverable that is assigned to this client. Cancelled and superseded
   * requests are staff bookkeeping and never shown.
   */
  private async approvalStates(
    tx: Tx,
    actor: Actor,
    sharedRevision: Map<string, number>,
  ): Promise<Map<string, PortalApprovalStateDto>> {
    const out = new Map<string, PortalApprovalStateDto>();
    if (sharedRevision.size === 0) return out;
    const rows = await tx.approvalStepApprover.findMany({
      where: {
        organizationId: actor.organizationId,
        membershipId: actor.membershipId,
        request: {
          resourceType: CLIENT_APPROVAL_RESOURCE,
          resourceId: { in: [...sharedRevision.keys()] },
          status: { in: ['pending', 'approved', 'rejected', 'changes_requested'] },
        },
      },
      include: { request: true, step: true },
      orderBy: { createdAt: 'desc' },
    });
    const decisions = await tx.approvalDecision.findMany({
      where: {
        organizationId: actor.organizationId,
        actorMembershipId: actor.membershipId,
        requestId: { in: [...new Set(rows.map((r) => r.requestId))] },
      },
      orderBy: { createdAt: 'desc' },
    });
    const decisionOf = new Map<string, (typeof decisions)[number]>();
    for (const d of decisions) if (!decisionOf.has(d.requestId)) decisionOf.set(d.requestId, d);

    // Newest request first per deliverable.
    const ordered = [...rows].sort(
      (a, b) => b.request.createdAt.getTime() - a.request.createdAt.getTime(),
    );
    for (const row of ordered) {
      const deliverableId = row.request.resourceId;
      if (out.has(deliverableId)) continue;
      const shared = sharedRevision.get(deliverableId);
      const current = shared === row.request.resourceRevision;
      const my = decisionOf.get(row.requestId);
      out.set(deliverableId, {
        requestId: row.requestId,
        status: row.request.status,
        revision: row.request.resourceRevision,
        current,
        canDecide:
          current &&
          row.request.status === 'pending' &&
          row.step.status === 'active' &&
          row.status === 'pending',
        myDecision: my
          ? {
              decision: my.decision,
              reason: my.reason,
              decidedAt: my.createdAt.toISOString(),
            }
          : null,
      });
    }
    return out;
  }

  // ---- downloads ------------------------------------------------------------------------------------------

  async download(actor: Actor, projectId: string, deliverableId: string): Promise<DownloadDto> {
    const target = await this.run(actor, async (tx) => {
      await this.requireProject(tx, actor, projectId);
      const share = (
        await this.visibleShares(tx, actor, {
          projectId,
          resourceType: 'deliverable',
          resourceId: deliverableId,
        })
      )[0];
      if (!share || share.revision === null) throw notFound('File');
      const version = await tx.deliverableVersion.findFirst({
        where: {
          organizationId: actor.organizationId,
          deliverableId,
          versionNo: share.revision,
        },
        select: { fileId: true },
      });
      if (!version) throw notFound('File');
      return version.fileId;
    });
    return this.files.downloadShared(actor, target, {
      resourceType: 'deliverable',
      resourceId: deliverableId,
    });
  }

  // ---- decisions ------------------------------------------------------------------------------------------

  /**
   * The client's decision, made through the approval engine on the EXACT revision that is shared. The guard runs in
   * the decision's own transaction: access granted, deliverable still shared, and the revision the client reviewed
   * is the shared one. The engine then checks assignment, one decision per step and the frozen revision.
   */
  async decide(
    actor: Actor,
    requestId: string,
    body: ClientDecisionBody,
  ): Promise<{ requestId: string; status: string }> {
    const request = await this.run(actor, (tx) =>
      tx.approvalRequest.findFirst({
        where: {
          id: requestId,
          organizationId: actor.organizationId,
          resourceType: CLIENT_APPROVAL_RESOURCE,
        },
        select: { id: true, resourceId: true },
      }),
    );
    if (!request) throw notFound('Approval');
    const result = await this.approvals.decideTrusted(
      actor,
      requestId,
      {
        decision: body.decision,
        ...(body.reason ? { reason: body.reason } : {}),
        resourceRevision: body.resourceRevision,
      },
      async (tx) => {
        const share = (
          await this.visibleShares(tx, actor, {
            resourceType: 'deliverable',
            resourceId: request.resourceId,
          })
        )[0];
        if (!share?.projectId) throw notFound('Approval');
        await this.requireProject(tx, actor, share.projectId);
        const assigned = await tx.approvalStepApprover.findFirst({
          where: {
            organizationId: actor.organizationId,
            requestId,
            membershipId: actor.membershipId,
          },
          select: { id: true },
        });
        if (!assigned) throw notFound('Approval');
        if (share.revision !== body.resourceRevision) {
          throw conflict('STALE_REVISION', 'A different revision is shared now; review it first', {
            currentRevision: share.revision,
            received: body.resourceRevision,
          });
        }
      },
    );
    await this.run(actor, async (tx) => {
      const share = await tx.clientShare.findFirst({
        where: {
          organizationId: actor.organizationId,
          resourceType: 'deliverable',
          resourceId: request.resourceId,
        },
        orderBy: { sharedAt: 'desc' },
        select: { projectId: true },
      });
      if (share?.projectId)
        this.events.changed(tx, actor.organizationId, share.projectId, 'approval');
    });
    return { requestId: result.id, status: result.status };
  }
}

function portalAllowed(principal: Principal, organizationId: string, projectId: string): boolean {
  return can(principal, 'client.portal_access', {
    organizationId,
    scopes: [{ type: 'project', id: projectId }],
  });
}
