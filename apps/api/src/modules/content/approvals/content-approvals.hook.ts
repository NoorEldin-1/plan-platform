import { HttpException, Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Principal } from '@plan/permissions';
import type {
  OutcomeContext,
  ResourceRef,
  ResourceSnapshot,
  SubmissionContext,
} from '@plan/workflow-engine';
import {
  APPROVAL_ERROR,
  ApprovalsService,
  type ApprovalResourceHook,
} from '../../approvals/index.js';
import type { Actor } from '../../organizations/actor.js';
import { conflict, notFound } from '../../organizations/errors.js';
import { CONTENT_ERROR } from '../content.errors.js';
import type {
  ContentActor,
  ContentHook,
  MaterialEdit,
  StatusChange,
  VersionFrozen,
} from '../content.hooks.js';
import { hashSnapshot, type ContentSnapshot } from '../content.snapshot.js';
import { PostsService } from '../posts.service.js';
import { decidingMemberships } from './approver-eligibility.js';
import { ClientApprovers } from './client-approvers.js';
import {
  CONTENT_APPROVAL_ERROR,
  noBrandApprover,
  noChanges,
  noClientApprover,
  notInReview,
  notSubmitter,
  routeMismatch,
  templateInvalid,
  versionMismatch,
} from './content-approvals.errors.js';

export const CONTENT_APPROVAL_RESOURCE = 'content_post';
export const DEFAULT_CONTENT_TEMPLATE_KEY = 'content-default';

/** What the approval request freezes next to the revision: the exact version and who may / may not decide it. */
export interface ContentApprovalData extends Record<string, unknown> {
  postId: string;
  brandId: string;
  versionId: string | null;
  versionNo: number | null;
  contentHash: string | null;
  title: string;
  channelCount: number;
  assetIds: string[];
  brandApprovalRequired: boolean;
  brandApproverIds: string[];
  clientApprovalRequired: boolean;
  clientApproverIds: string[];
  /** The author: never an approver and never able to decide, whatever the template says. */
  excludedApproverIds: string[];
}

const uniq = (ids: readonly string[]): string[] => [...new Set(ids)].sort();

/**
 * Wires content posts to the approval engine (task 3.3).
 *
 * - Submitting a post freezes a version (3.2); this hook then opens the approval request bound to that exact
 *   revision and version, on the brand's route.
 * - The engine's decision comes back through {@link onOutcome} inside the decision's transaction: approved moves the
 *   post to `approved` (binding to the frozen version), changes requested / rejected / withdrawn move it back.
 * - Any edit, withdrawal or cancellation of the post withdraws the open request.
 */
@Injectable()
export class ContentApprovalHook implements ContentHook {
  constructor(
    private readonly approvals: ApprovalsService,
    private readonly posts: PostsService,
    private readonly clients: ClientApprovers,
  ) {}

  // ---- the resource hook of the approval engine ---------------------------------------------------------

  readonly resourceHook: ApprovalResourceHook = {
    resourceType: CONTENT_APPROVAL_RESOURCE,
    getSnapshot: (tx, ref) => this.getSnapshot(tx, ref),
    beforeSubmit: (ctx) => this.beforeSubmit(ctx),
    onOutcome: (ctx) => this.onOutcome(ctx),
  };

  /** The route a brand's content takes: its override template, else the organization default. */
  async routeKey(tx: Tx, organizationId: string, brandId: string): Promise<string> {
    const s = await tx.contentApprovalSetting.findFirst({
      where: { organizationId, brandId },
      select: { templateKey: true },
    });
    return s?.templateKey ?? DEFAULT_CONTENT_TEMPLATE_KEY;
  }

  /** Everything the request must freeze about the post's CURRENT frozen version. */
  async buildData(
    tx: Tx,
    organizationId: string,
    postId: string,
  ): Promise<ContentApprovalData | null> {
    const post = await tx.contentPost.findFirst({ where: { id: postId, organizationId } });
    if (!post) return null;
    const version = post.currentVersionId
      ? await tx.contentVersion.findFirst({ where: { id: post.currentVersionId, organizationId } })
      : null;
    const snapshot = (version?.snapshot ?? null) as ContentSnapshot | null;
    const settings = await tx.contentApprovalSetting.findFirst({
      where: { organizationId, brandId: post.brandId },
    });
    const brandRequired = settings?.brandApprovalRequired ?? false;
    const clientRequired = settings?.clientApprovalRequired ?? false;
    const clientApproverIds =
      clientRequired && version
        ? uniq(
            await this.clients.current.resolve(tx, {
              organizationId,
              brandId: post.brandId,
              postId: post.id,
              versionId: version.id,
              recipientIds: settings?.clientRecipientIds ?? [],
            }),
          )
        : [];
    const brandApproverIds = brandRequired
      ? await decidingMemberships(tx, organizationId, settings?.brandApproverMembershipIds ?? [])
      : [];
    const assetIds = uniq((snapshot?.variants ?? []).flatMap((v) => v.media.map((m) => m.assetId)));
    return {
      postId: post.id,
      brandId: post.brandId,
      versionId: version?.id ?? null,
      versionNo: version?.versionNo ?? null,
      contentHash: version?.contentHash ?? null,
      title: post.title,
      channelCount: snapshot?.variants.length ?? 0,
      assetIds,
      brandApprovalRequired: brandRequired,
      brandApproverIds,
      clientApprovalRequired: clientRequired,
      clientApproverIds,
      excludedApproverIds: uniq([
        post.ownerMembershipId,
        post.createdByMembershipId,
        ...(version ? [version.frozenByMembershipId] : []),
      ]),
    };
  }

  private async getSnapshot(tx: Tx, ref: ResourceRef): Promise<ResourceSnapshot | null> {
    // Row lock: a decision reads the revision under the post lock, so an edit either committed before (the decision
    // is stale) or waits for the decision to commit (and then withdraws the already advanced request). Editors
    // never wait on a request lock (SKIP LOCKED), so this order cannot deadlock.
    const rows = await tx.$queryRaw<{ revision: number }[]>`
      SELECT revision FROM content_posts
       WHERE organization_id = ${ref.organizationId}::uuid AND id = ${ref.resourceId}::uuid
       FOR UPDATE`;
    const post = rows[0];
    if (!post) return null;
    const data = await this.buildData(tx, ref.organizationId, ref.resourceId);
    return { revision: post.revision, ...(data ? { data } : {}) };
  }

  /**
   * Whatever opens the request (the freeze below, or a person through the generic approvals API) must be about
   * the post's current frozen version, from the member who froze it, on the brand's own route.
   */
  private async beforeSubmit(ctx: SubmissionContext<Tx>): Promise<void> {
    const { tx, organizationId } = ctx;
    const post = await tx.contentPost.findFirst({
      where: { id: ctx.resourceId, organizationId },
    });
    if (!post) throw notFound('Post');
    if (post.status !== 'in_review' || !post.currentVersionId) throw notInReview(post.status);
    const version = await tx.contentVersion.findFirst({
      where: { id: post.currentVersionId, organizationId },
    });
    if (!version || version.frozenByMembershipId !== ctx.submitterMembershipId)
      throw notSubmitter();
    const route = await this.routeKey(tx, organizationId, post.brandId);
    if (ctx.templateKey !== route) throw routeMismatch(route, ctx.templateKey);
    const data = await this.buildData(tx, organizationId, post.id);
    if (data?.brandApprovalRequired && data.brandApproverIds.length === 0) throw noBrandApprover();
    if (data?.clientApprovalRequired && data.clientApproverIds.length === 0)
      throw noClientApprover();
    // The client resolver is told which clients will be asked about this exact version (the portal shares it with
    // them). Whatever opens the request passes here, in the request's own transaction: it rolls back with it.
    if (
      data?.clientApprovalRequired &&
      data.versionId &&
      data.versionNo !== null &&
      this.clients.current.onRequestOpened
    )
      await this.clients.current.onRequestOpened(tx, {
        organizationId,
        postId: post.id,
        versionId: data.versionId,
        versionNo: data.versionNo,
        actorMembershipId: ctx.submitterMembershipId,
        clientApproverIds: data.clientApproverIds,
      });
  }

  /** The engine's final word, in the decision's transaction. */
  private async onOutcome(ctx: OutcomeContext<Tx>): Promise<void> {
    const { tx, organizationId } = ctx;
    // the request is over (decided or withdrawn): the client's window onto the frozen version closes with it
    await this.endClientStep(ctx);
    if (ctx.outcome === 'superseded') return;
    const post = await tx.contentPost.findFirst({
      where: { id: ctx.resourceId, organizationId },
    });
    if (!post) return;
    const versionId = typeof ctx.data.versionId === 'string' ? ctx.data.versionId : null;
    const live =
      post.status === 'in_review' &&
      post.revision === ctx.resourceRevision &&
      !!versionId &&
      post.currentVersionId === versionId;
    if (!live) {
      // the post already moved on (edited, withdrawn, cancelled): nothing to release, and nothing may be approved
      if (ctx.outcome === 'approved')
        throw conflict(
          CONTENT_ERROR.VERSION_STALE,
          'The post changed since this version was frozen',
        );
      return;
    }
    const actor = await this.actorFor(ctx);
    try {
      await this.release(tx, actor, post.id, versionId, ctx);
    } catch (e) {
      // the post moved between the check above and the transition: say so with the stale code
      if (
        e instanceof HttpException &&
        e.getStatus() === 409 &&
        (e.getResponse() as { code?: string }).code !== CONTENT_ERROR.VERSION_STALE &&
        (e.getResponse() as { code?: string }).code !== CONTENT_APPROVAL_ERROR.VERSION_MISMATCH
      )
        throw conflict(
          CONTENT_ERROR.VERSION_STALE,
          'The post changed since this version was frozen',
        );
      throw e;
    }
  }

  /** A withdrawn or superseded request takes its version away from the clients it was shared with. */
  private async endClientStep(ctx: OutcomeContext<Tx>): Promise<void> {
    const hook = this.clients.current.onRequestEnded;
    const versionId = typeof ctx.data.versionId === 'string' ? ctx.data.versionId : null;
    if (!hook || !versionId) return;
    let actorMembershipId = ctx.actorMembershipId;
    if (!actorMembershipId) {
      const r = await ctx.tx.approvalRequest.findFirstOrThrow({
        where: { id: ctx.requestId, organizationId: ctx.organizationId },
        select: { submitterMembershipId: true },
      });
      actorMembershipId = r.submitterMembershipId;
    }
    await hook.call(this.clients.current, ctx.tx, {
      organizationId: ctx.organizationId,
      requestId: ctx.requestId,
      versionId,
      actorMembershipId,
      reason: ctx.outcome === 'cancelled' || ctx.outcome === 'superseded' ? 'withdrawn' : 'decided',
    });
  }

  private async release(
    tx: Tx,
    actor: Actor,
    postId: string,
    versionId: string,
    ctx: OutcomeContext<Tx>,
  ): Promise<void> {
    const { organizationId } = ctx;
    switch (ctx.outcome) {
      case 'approved': {
        await this.assertVersionIntact(tx, organizationId, postId, versionId, ctx);
        await this.posts.engineTransition(tx, actor, postId, 'approved', 'approval', {
          versionId,
        });
        return;
      }
      case 'changes_requested':
        await this.posts.engineTransition(tx, actor, postId, 'changes_requested', 'approval');
        return;
      case 'rejected':
      case 'cancelled':
        // the author starts again from production (a rejection / a withdrawn request ends this review round)
        await this.posts.engineTransition(tx, actor, postId, 'in_production', 'approval');
        return;
    }
  }

  /** The approved bytes are the frozen bytes: the stored snapshot still hashes to what the request froze. */
  private async assertVersionIntact(
    tx: Tx,
    organizationId: string,
    postId: string,
    versionId: string,
    ctx: OutcomeContext<Tx>,
  ): Promise<void> {
    const v = await tx.contentVersion.findFirst({ where: { id: versionId, organizationId } });
    const ok =
      !!v &&
      v.postId === postId &&
      v.revision === ctx.resourceRevision &&
      v.contentHash === ctx.data.contentHash &&
      hashSnapshot(v.snapshot as unknown as ContentSnapshot) === v.contentHash;
    if (!ok) throw versionMismatch({ versionId });
  }

  /** The member who closed the request (or its submitter when it closed itself), with no authority of its own. */
  private async actorFor(ctx: OutcomeContext<Tx>): Promise<Actor> {
    const { tx, organizationId } = ctx;
    let membershipId = ctx.actorMembershipId;
    if (!membershipId) {
      const r = await tx.approvalRequest.findFirstOrThrow({
        where: { id: ctx.requestId, organizationId },
        select: { submitterMembershipId: true },
      });
      membershipId = r.submitterMembershipId;
    }
    const m = await tx.membership.findFirstOrThrow({
      where: { id: membershipId, organizationId },
      select: { userId: true },
    });
    const principal: Principal = {
      userId: m.userId,
      organizationId,
      membershipId,
      status: 'active',
      membershipType: 'internal',
      grants: [],
    };
    return { userId: m.userId, organizationId, membershipId, principal };
  }

  // ---- the content side ------------------------------------------------------------------------------------

  async onVersionFrozen(tx: Tx, actor: Actor, frozen: VersionFrozen): Promise<void> {
    // organizations created before this task, or restored from a backup, still get their default route
    await tx.$executeRaw`SELECT plan_ensure_content_approval_templates(${actor.organizationId}::uuid)`;
    const templateKey = await this.routeKey(tx, actor.organizationId, frozen.brandId);
    const route = await tx.approvalTemplate.findFirst({
      where: {
        organizationId: actor.organizationId,
        key: templateKey,
        resourceType: CONTENT_APPROVAL_RESOURCE,
        archivedAt: null,
      },
      select: { id: true },
    });
    if (!route) throw templateInvalid(templateKey);
    try {
      const requestId = await this.approvals.submitInTx(tx, actor, {
        resourceType: CONTENT_APPROVAL_RESOURCE,
        resourceId: frozen.postId,
        resourceRevision: frozen.revision,
        templateKey,
      });
      await this.recordAssetFiles(tx, actor.organizationId, requestId, frozen.versionId);
    } catch (e) {
      if (
        e instanceof HttpException &&
        (e.getResponse() as { code?: string }).code === APPROVAL_ERROR.DUPLICATE_SUBMISSION
      )
        throw noChanges();
      throw e;
    }
  }

  /**
   * The exact media files of the frozen version, one row per file: what the request's approvers may open (see
   * `ContentApprovalsService.mayOpenFile`). Indexed by file so a read is a single lookup.
   */
  private async recordAssetFiles(
    tx: Tx,
    organizationId: string,
    requestId: string,
    versionId: string,
  ): Promise<void> {
    const version = await tx.contentVersion.findFirst({ where: { id: versionId, organizationId } });
    const snapshot = (version?.snapshot ?? null) as ContentSnapshot | null;
    const seen = new Set<string>();
    for (const v of snapshot?.variants ?? [])
      for (const m of v.media) {
        if (seen.has(m.fileId)) continue;
        seen.add(m.fileId);
        await tx.$executeRaw`
          INSERT INTO content_approval_files (organization_id, request_id, file_id, asset_version_id)
          VALUES (${organizationId}::uuid, ${requestId}::uuid, ${m.fileId}::uuid, ${m.assetVersionId}::uuid)`;
      }
  }

  /** An edit, reopening or withdrawal invalidates the review of the old revision. */
  async onMaterialEdit(tx: Tx, actor: Actor, edit: MaterialEdit): Promise<void> {
    await this.withdrawOpenRequests(tx, actor, edit.postId, 'The content was changed');
  }

  async onStatusChange(tx: Tx, actor: ContentActor, change: StatusChange): Promise<void> {
    if ('system' in actor) return;
    if (change.to === 'cancelled')
      await this.withdrawOpenRequests(tx, actor, change.postId, 'The post was cancelled');
  }

  /**
   * Withdraws the pending request of a post. A request that an approver is deciding right now is skipped (taking
   * that lock here would invert the lock order of a decision, request then post): that decision then fails on the
   * stale post, or the request is superseded by the next decision attempt.
   */
  private async withdrawOpenRequests(
    tx: Tx,
    actor: Actor,
    postId: string,
    reason: string,
  ): Promise<void> {
    const open = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM approval_requests
       WHERE organization_id = ${actor.organizationId}::uuid
         AND resource_type = ${CONTENT_APPROVAL_RESOURCE}
         AND resource_id = ${postId}::uuid
         AND status = 'pending'
       FOR UPDATE SKIP LOCKED`;
    for (const r of open) await this.approvals.cancelInTx(tx, actor, r.id, reason);
  }
}
