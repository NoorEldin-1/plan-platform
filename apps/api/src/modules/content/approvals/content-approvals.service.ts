import { HttpException, Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import { ApprovalsService, type RequestDto } from '../../approvals/index.js';
import type { Actor } from '../../organizations/actor.js';
import { recordChange } from '../../organizations/audit.js';
import { authorize } from '../../organizations/authz.js';
import { notFound, staleVersion, unprocessable, ORG_ERROR } from '../../organizations/errors.js';
import { ContentAccess } from '../content.access.js';
import { hashSnapshot, type ContentSnapshot } from '../content.snapshot.js';
import { ClientApprovers } from './client-approvers.js';
import { decidingMemberships } from './approver-eligibility.js';
import { approverInvalid, templateInvalid } from './content-approvals.errors.js';
import {
  CONTENT_APPROVAL_RESOURCE,
  ContentApprovalHook,
  DEFAULT_CONTENT_TEMPLATE_KEY,
} from './content-approvals.hook.js';
import type { PutApprovalSettingsBody } from './content-approvals.schemas.js';

export interface ApprovalSettingsDto {
  brandId: string;
  /** The key of the route this brand's content takes right now. */
  effectiveTemplateKey: string;
  defaultTemplateKey: string;
  templateKey: string | null;
  brandApprovalRequired: boolean;
  brandApproverMembershipIds: string[];
  clientApprovalRequired: boolean;
  clientRecipientIds: string[];
  /** Null until the brand has its own settings. */
  version: number | null;
  canManage: boolean;
}

export interface ContentApprovalSummaryDto {
  requestId: string;
  postId: string;
  title: string;
  brandId: string;
  brandName: string;
  versionNo: number;
  channels: { provider: string; accountName: string }[];
  /** The post moved past the frozen version this request is about. */
  stale: boolean;
}

export interface ContentApprovalPreviewDto {
  /** The approval request with its steps, decisions and what the caller may do; null when the caller may only view. */
  request: RequestDto | null;
  requestId: string;
  requestStatus: string;
  post: {
    id: string;
    brandId: string;
    brandName: string;
    title: string;
    status: string;
    revision: number;
    stale: boolean;
  };
  version: {
    id: string;
    versionNo: number;
    revision: number;
    contentHash: string;
    /** The stored snapshot still hashes to the frozen hash, and the request froze the same hash. */
    verified: boolean;
    frozenAt: string;
    frozenBy: { membershipId: string; displayName: string | null };
  };
  /** Exactly what was frozen: every channel variant with its copy and media asset versions. */
  snapshot: ContentSnapshot;
}

export interface PostApprovalDto {
  requestId: string;
  status: string;
  resourceRevision: number;
  versionId: string | null;
  versionNo: number | null;
  createdAt: string;
  closedAt: string | null;
}

type RequestRow = {
  id: string;
  status: string;
  resourceId: string;
  resourceRevision: number;
  submitterMembershipId: string;
  data: unknown;
};

const dataOf = (r: { data: unknown }): Record<string, unknown> =>
  r.data && typeof r.data === 'object' ? (r.data as Record<string, unknown>) : {};
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

@Injectable()
export class ContentApprovalsService {
  constructor(
    private readonly access: ContentAccess,
    private readonly approvals: ApprovalsService,
    private readonly hook: ContentApprovalHook,
    private readonly clients: ClientApprovers,
  ) {}

  // ---- who may look at a request ---------------------------------------------------------------------

  /**
   * The submitter, anyone assigned to the request, an active delegate of an approver, and members who can read the
   * brand's content. Everybody else gets a 404.
   */
  async mayView(tx: Tx, actor: Actor, req: RequestRow): Promise<boolean> {
    if (req.submitterMembershipId === actor.membershipId) return true;
    const org = actor.organizationId;
    const assigned = await tx.approvalStepApprover.findMany({
      where: { organizationId: org, requestId: req.id },
      select: { membershipId: true },
    });
    const approvers = assigned.map((a) => a.membershipId);
    if (approvers.includes(actor.membershipId)) return true;
    if (approvers.length > 0) {
      const now = new Date();
      const delegations = await tx.approvalDelegation.findMany({
        where: {
          organizationId: org,
          delegateMembershipId: actor.membershipId,
          delegatorMembershipId: { in: approvers },
          revokedAt: null,
          startsAt: { lte: now },
          endsAt: { gt: now },
        },
        select: { resourceTypes: true },
      });
      if (
        delegations.some(
          (d) =>
            d.resourceTypes.length === 0 || d.resourceTypes.includes(CONTENT_APPROVAL_RESOURCE),
        )
      )
        return true;
    }
    if (!can(actor.principal, 'social.read', orgResource(org))) return false;
    const post = await tx.contentPost.findFirst({
      where: { id: req.resourceId, organizationId: org },
      select: { brandId: true },
    });
    if (!post) return false;
    const visible = await this.access.visibleBrandIds(tx, actor);
    return visible === 'all' || visible.includes(post.brandId);
  }

  private async loadRequest(tx: Tx, actor: Actor, requestId: string) {
    const req = await tx.approvalRequest.findFirst({
      where: {
        id: requestId,
        organizationId: actor.organizationId,
        resourceType: CONTENT_APPROVAL_RESOURCE,
      },
    });
    if (!req || !(await this.mayView(tx, actor, req))) throw notFound('Approval request');
    return req;
  }

  /**
   * The grant that lets a reviewer open the media of the version they review (see `MediaReadGrants`): ONE exact
   * file, frozen by a request the caller submitted, is assigned to, or holds an active delegation for, and only
   * while that request is open or was decided (a withdrawn or superseded request grants nothing). Newer versions
   * of the same asset are other files and are never covered. A single indexed lookup, whatever the asset's reach.
   */
  async mayOpenFile(
    tx: Tx,
    actor: Actor,
    assetId: string,
    fileId: string,
    requestId: string | null = null,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<{ ok: number }[]>`
      SELECT 1 AS ok
        FROM content_approval_files f
        JOIN media_asset_versions v
          ON v.organization_id = f.organization_id AND v.id = f.asset_version_id
        JOIN approval_requests r
          ON r.organization_id = f.organization_id AND r.id = f.request_id
       WHERE f.organization_id = ${actor.organizationId}::uuid
         AND f.file_id = ${fileId}::uuid
         AND v.file_id = f.file_id
         AND (${requestId}::uuid IS NULL OR f.request_id = ${requestId}::uuid)
         AND v.asset_id = ${assetId}::uuid
         AND r.resource_type = ${CONTENT_APPROVAL_RESOURCE}
         AND r.status IN ('pending', 'approved', 'rejected', 'changes_requested')
         AND (
           r.submitter_membership_id = ${actor.membershipId}::uuid
           OR EXISTS (
             SELECT 1 FROM approval_step_approvers a
              WHERE a.organization_id = r.organization_id AND a.request_id = r.id
                AND (
                  a.membership_id = ${actor.membershipId}::uuid
                  OR EXISTS (
                    SELECT 1 FROM approval_delegations d
                     WHERE d.organization_id = r.organization_id
                       AND d.delegate_membership_id = ${actor.membershipId}::uuid
                       AND d.delegator_membership_id = a.membership_id
                       AND d.revoked_at IS NULL AND d.starts_at <= now() AND d.ends_at > now()
                       AND (cardinality(d.resource_types) = 0
                            OR ${CONTENT_APPROVAL_RESOURCE} = ANY (d.resource_types)))
                )
           )
         )
       LIMIT 1`;
    return rows.length > 0;
  }

  // ---- previews ----------------------------------------------------------------------------------------

  private async names(tx: Tx, org: string, ids: string[]): Promise<Map<string, string | null>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.membership.findMany({
      where: { organizationId: org, id: { in: ids } },
      select: { id: true, user: { select: { displayName: true } } },
    });
    return new Map(rows.map((r) => [r.id, r.user.displayName]));
  }

  /** The frozen version a request is bound to, with the live post it belongs to. */
  private async bound(tx: Tx, org: string, req: RequestRow) {
    const data = dataOf(req);
    const versionId = str(data.versionId);
    const [post, version] = await Promise.all([
      tx.contentPost.findFirst({ where: { id: req.resourceId, organizationId: org } }),
      versionId
        ? tx.contentVersion.findFirst({ where: { id: versionId, organizationId: org } })
        : Promise.resolve(null),
    ]);
    if (!post || !version || version.postId !== post.id) throw notFound('Approval request');
    const brand = await tx.brand.findFirst({
      where: { id: post.brandId, organizationId: org },
      select: { name: true },
    });
    return {
      data,
      post,
      version,
      brandName: brand?.name ?? '',
      stale: post.revision !== req.resourceRevision || post.currentVersionId !== version.id,
    };
  }

  async preview(actor: Actor, requestId: string): Promise<ContentApprovalPreviewDto> {
    const loaded = await this.access.run(actor, async (tx) => {
      const req = await this.loadRequest(tx, actor, requestId);
      const b = await this.bound(tx, actor.organizationId, req);
      const names = await this.names(tx, actor.organizationId, [b.version.frozenByMembershipId]);
      return { req, b, names };
    });
    const { req, b, names } = loaded;
    const snapshot = b.version.snapshot as unknown as ContentSnapshot;
    // the engine's own view carries the steps and what the caller may decide; a viewer without it still sees the content
    const request = await this.approvals.get(actor, requestId).catch((e: unknown) => {
      // only "not allowed / not visible there" means view-only; anything else is a real failure
      if (e instanceof HttpException && (e.getStatus() === 403 || e.getStatus() === 404))
        return null;
      throw e;
    });
    return {
      request,
      requestId: req.id,
      requestStatus: req.status,
      post: {
        id: b.post.id,
        brandId: b.post.brandId,
        brandName: b.brandName,
        title: b.post.title,
        status: b.post.status,
        revision: b.post.revision,
        stale: b.stale,
      },
      version: {
        id: b.version.id,
        versionNo: b.version.versionNo,
        revision: b.version.revision,
        contentHash: b.version.contentHash,
        verified:
          hashSnapshot(snapshot) === b.version.contentHash &&
          b.data.contentHash === b.version.contentHash,
        frozenAt: b.version.createdAt.toISOString(),
        frozenBy: {
          membershipId: b.version.frozenByMembershipId,
          displayName: names.get(b.version.frozenByMembershipId) ?? null,
        },
      },
      snapshot,
    };
  }

  /** Short descriptions for approval inbox entries; requests the caller may not see are left out. */
  async summaries(
    actor: Actor,
    requestIds: string[],
  ): Promise<{ items: ContentApprovalSummaryDto[] }> {
    return this.access.run(actor, async (tx) => {
      const reqs = await tx.approvalRequest.findMany({
        where: {
          organizationId: actor.organizationId,
          id: { in: requestIds },
          resourceType: CONTENT_APPROVAL_RESOURCE,
        },
      });
      const items: ContentApprovalSummaryDto[] = [];
      for (const req of reqs) {
        if (!(await this.mayView(tx, actor, req))) continue;
        const b = await this.bound(tx, actor.organizationId, req).catch(() => null);
        if (!b) continue;
        const snapshot = b.version.snapshot as unknown as ContentSnapshot;
        items.push({
          requestId: req.id,
          postId: b.post.id,
          title: snapshot.title,
          brandId: b.post.brandId,
          brandName: b.brandName,
          versionNo: b.version.versionNo,
          channels: snapshot.variants.map((v) => ({
            provider: v.provider,
            accountName: v.accountName,
          })),
          stale: b.stale,
        });
      }
      return { items };
    });
  }

  /** Every approval round of a post, newest first (the post's approval history). */
  async forPost(actor: Actor, postId: string): Promise<{ items: PostApprovalDto[] }> {
    return this.access.run(actor, async (tx) => {
      const post = await tx.contentPost.findFirst({
        where: { id: postId, organizationId: actor.organizationId },
        select: { brandId: true },
      });
      if (!post) throw notFound('Post');
      await this.access.readableBrand(tx, actor, post.brandId);
      const rows = await tx.approvalRequest.findMany({
        where: {
          organizationId: actor.organizationId,
          resourceType: CONTENT_APPROVAL_RESOURCE,
          resourceId: postId,
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
      return {
        items: rows.map((r) => {
          const d = dataOf(r);
          return {
            requestId: r.id,
            status: r.status,
            resourceRevision: r.resourceRevision,
            versionId: str(d.versionId),
            versionNo: typeof d.versionNo === 'number' ? d.versionNo : null,
            createdAt: r.createdAt.toISOString(),
            closedAt: r.closedAt?.toISOString() ?? null,
          };
        }),
      };
    });
  }

  // ---- the brand override --------------------------------------------------------------------------------

  private canManage(actor: Actor): boolean {
    return can(actor.principal, 'social.manage_brand', orgResource(actor.organizationId));
  }

  private toSettingsDto(
    actor: Actor,
    brandId: string,
    row: {
      templateKey: string | null;
      brandApprovalRequired: boolean;
      brandApproverMembershipIds: string[];
      clientApprovalRequired: boolean;
      clientRecipientIds: string[];
      version: number;
    } | null,
  ): ApprovalSettingsDto {
    return {
      brandId,
      effectiveTemplateKey: row?.templateKey ?? DEFAULT_CONTENT_TEMPLATE_KEY,
      defaultTemplateKey: DEFAULT_CONTENT_TEMPLATE_KEY,
      templateKey: row?.templateKey ?? null,
      brandApprovalRequired: row?.brandApprovalRequired ?? false,
      brandApproverMembershipIds: row?.brandApproverMembershipIds ?? [],
      clientApprovalRequired: row?.clientApprovalRequired ?? false,
      clientRecipientIds: row?.clientRecipientIds ?? [],
      version: row?.version ?? null,
      canManage: this.canManage(actor),
    };
  }

  async getSettings(actor: Actor, brandId: string): Promise<ApprovalSettingsDto> {
    return this.access.run(actor, async (tx) => {
      await this.access.readableBrand(tx, actor, brandId);
      const row = await tx.contentApprovalSetting.findFirst({
        where: { organizationId: actor.organizationId, brandId },
      });
      return this.toSettingsDto(actor, brandId, row);
    });
  }

  async putSettings(
    actor: Actor,
    brandId: string,
    body: PutApprovalSettingsBody,
  ): Promise<ApprovalSettingsDto> {
    authorize(actor.principal, 'social.manage_brand', orgResource(actor.organizationId));
    return this.access.run(actor, async (tx) => {
      const brand = await this.access.brands.loadVisible(tx, actor, brandId);
      const org = actor.organizationId;

      if (body.templateKey) {
        const t = await tx.approvalTemplate.findFirst({
          where: {
            organizationId: org,
            key: body.templateKey,
            resourceType: CONTENT_APPROVAL_RESOURCE,
            archivedAt: null,
          },
          select: { id: true },
        });
        if (!t) throw templateInvalid(body.templateKey);
      }
      const brandApprovers = [...new Set(body.brandApproverMembershipIds)];
      if (brandApprovers.length > 0) {
        const eligible = await decidingMemberships(tx, org, brandApprovers);
        const bad = brandApprovers.filter((id) => !eligible.includes(id));
        if (bad.length > 0) throw approverInvalid('brandApproverMembershipIds', bad);
      }
      const recipients = [...new Set(body.clientRecipientIds)];
      const badRecipients = await this.clients.current.invalidRecipients(tx, {
        organizationId: org,
        brandId,
        recipientIds: recipients,
      });
      if (badRecipients.length > 0) throw approverInvalid('clientRecipientIds', badRecipients);

      const existing = await tx.contentApprovalSetting.findFirst({
        where: { organizationId: org, brandId },
      });
      const data = {
        templateKey: body.templateKey,
        brandApprovalRequired: body.brandApprovalRequired,
        brandApproverMembershipIds: brandApprovers,
        clientApprovalRequired: body.clientApprovalRequired,
        clientRecipientIds: recipients,
        updatedByMembershipId: actor.membershipId,
      };
      let after;
      if (!existing) {
        if (body.expectedVersion !== undefined) throw staleVersion('Approval settings');
        try {
          after = await tx.contentApprovalSetting.create({
            data: { organizationId: org, brandId, ...data },
          });
        } catch (e) {
          if ((e as { code?: string }).code === 'P2002') throw staleVersion('Approval settings');
          throw e;
        }
      } else {
        if (body.expectedVersion === undefined)
          throw unprocessable(ORG_ERROR.VALIDATION_FAILED, 'The request is not valid', {
            fields: { expectedVersion: ['The current version is required'] },
          });
        const res = await tx.contentApprovalSetting.updateMany({
          where: { id: existing.id, organizationId: org, version: body.expectedVersion },
          data,
        });
        if (res.count === 0) throw staleVersion('Approval settings');
        after = await tx.contentApprovalSetting.findFirstOrThrow({ where: { id: existing.id } });
      }
      await recordChange(tx, actor, {
        operation: 'content.approval_settings.update',
        resourceType: 'brand',
        resourceId: brand.id,
        summary: {
          before: existing
            ? {
                templateKey: existing.templateKey,
                brandApprovalRequired: existing.brandApprovalRequired,
                clientApprovalRequired: existing.clientApprovalRequired,
              }
            : null,
          after: {
            templateKey: after.templateKey,
            brandApprovalRequired: after.brandApprovalRequired,
            clientApprovalRequired: after.clientApprovalRequired,
          },
        },
        eventType: 'content.approval_settings.updated',
        payload: { brandId: brand.id },
      });
      await this.clients.current.onRecipientsChanged?.(tx, {
        organizationId: org,
        brandId,
        recipientIds: recipients,
        actorMembershipId: actor.membershipId,
      });
      return this.toSettingsDto(actor, brandId, after);
    });
  }

  /**
   * Staff take the frozen version of a post away from its clients (the request itself stays open: cancel it
   * separately). Needs `social.manage_brand` on a visible brand; audited.
   */
  async unshareFromClients(actor: Actor, postId: string): Promise<void> {
    authorize(actor.principal, 'social.manage_brand', orgResource(actor.organizationId));
    await this.access.run(actor, async (tx) => {
      const org = actor.organizationId;
      const post = await tx.contentPost.findFirst({ where: { id: postId, organizationId: org } });
      if (!post) throw notFound('Post');
      await this.access.brands.loadVisible(tx, actor, post.brandId);
      const open = await tx.approvalRequest.findFirst({
        where: {
          organizationId: org,
          resourceType: CONTENT_APPROVAL_RESOURCE,
          resourceId: postId,
          status: 'pending',
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, data: true },
      });
      const versionId = (open?.data as { versionId?: unknown } | null)?.versionId;
      if (!open || typeof versionId !== 'string') throw notFound('Open approval request');
      await this.clients.current.onRequestEnded?.(tx, {
        organizationId: org,
        requestId: open.id,
        versionId,
        actorMembershipId: actor.membershipId,
        reason: 'unshared',
      });
      await recordChange(tx, actor, {
        operation: 'content.client_share.remove',
        resourceType: 'content_post',
        resourceId: postId,
        summary: { requestId: open.id, versionId },
      });
    });
  }
}
