import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { flushAfterCommit } from '../../database/after-commit.js';
import { DB } from '../../database/database.module.js';
import { ApprovalsService } from '../approvals/index.js';
import { CONTENT_APPROVAL_RESOURCE, ContentApprovalsService } from '../content/approvals/index.js';
import type { ContentSnapshot } from '../content/content.snapshot.js';
import { FilesService, type DownloadDto } from '../files/index.js';
import type { Actor } from '../organizations/actor.js';
import { notFound } from '../organizations/errors.js';
import { CONTENT_SHARE_TYPE } from './portal.constants.js';
import type { ContentDecisionBody } from './portal.schemas.js';

export interface PortalContentDecisionDto {
  decision: 'approve' | 'reject' | 'request_changes';
  reason: string | null;
  decidedAt: string;
}

export interface PortalContentItemDto {
  requestId: string;
  status: string;
  /** The post revision the request froze: send it back with the decision. */
  revision: number;
  versionNo: number;
  title: string;
  brandName: string;
  channels: { provider: string; accountName: string }[];
  requestedAt: string;
  /**
   * True while the frozen version is still open to this client (preview, media, decision). Once the request is
   * decided the client keeps a read-only record (title, decision, date, own comment) and nothing else.
   */
  reviewable: boolean;
  /** Pending, the client step is active for this client and the post still is the frozen version. */
  canDecide: boolean;
  myDecision: PortalContentDecisionDto | null;
}

export interface PortalContentDetailDto extends PortalContentItemDto {
  brief: string | null;
  caption: string;
  variants: {
    provider: string;
    accountName: string;
    copy: string;
    media: {
      fileId: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      kind: 'image' | 'video' | 'document';
    }[];
  }[];
}

const VISIBLE_STATUSES = ['pending', 'approved', 'rejected', 'changes_requested'] as const;
const DECIDED = new Set(['approved', 'rejected', 'changes_requested']);
const LIST_LIMIT = 200;

type LoadedItem = {
  dto: PortalContentItemDto;
  snapshot: ContentSnapshot;
  assetByFile: Map<string, string>;
  record: boolean;
};

/**
 * The client's side of content approvals (task 3.3b). A frozen content version is visible to a client only when
 * (1) the client is an active client account, (2) an ACTIVE `content_version` share names this client, (3) the client
 * is an approver recorded on the request that froze that exact version and (4) the request is still open or was
 * decided (a withdrawn or superseded request, or an unshared version, is simply not there: 404). Decisions go through
 * the approval engine's trusted path, which still enforces assignment, one decision per step and the frozen revision.
 */
@Injectable()
export class PortalContentService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly approvals: ApprovalsService,
    private readonly contentApprovals: ContentApprovalsService,
    private readonly files: FilesService,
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
    await flushAfterCommit(last);
    return result;
  }

  /** Items of this client; `requestId` narrows to one. Everything not shared with this client is absent. */
  private async load(tx: Tx, actor: Actor, requestId?: string): Promise<Map<string, LoadedItem>> {
    const out = new Map<string, LoadedItem>();
    if (actor.principal.membershipType !== 'client' || actor.principal.status !== 'active')
      return out;
    const org = actor.organizationId;
    const rows = await tx.approvalStepApprover.findMany({
      where: {
        organizationId: org,
        membershipId: actor.membershipId,
        request: {
          ...(requestId ? { id: requestId } : {}),
          resourceType: CONTENT_APPROVAL_RESOURCE,
          status: { in: [...VISIBLE_STATUSES] },
        },
      },
      include: { request: true, step: true },
      orderBy: { createdAt: 'desc' },
      take: LIST_LIMIT,
    });
    if (rows.length === 0) return out;
    const versionOf = (r: (typeof rows)[number]): string | null => {
      const d = r.request.data as { versionId?: unknown } | null;
      return typeof d?.versionId === 'string' ? d.versionId : null;
    };
    const versionIds = [...new Set(rows.map(versionOf).filter((v): v is string => !!v))];
    // shares that are active AND name this client
    const shares = await tx.clientShare.findMany({
      where: {
        organizationId: org,
        resourceType: CONTENT_SHARE_TYPE,
        resourceId: { in: versionIds },
        unsharedAt: null,
        audience: 'named',
      },
      select: { id: true, resourceId: true },
    });
    const mine = new Set(
      (
        await tx.clientShareRecipient.findMany({
          where: {
            organizationId: org,
            membershipId: actor.membershipId,
            shareId: { in: shares.map((s) => s.id) },
          },
          select: { shareId: true },
        })
      ).map((r) => r.shareId),
    );
    const sharedVersions = new Set(shares.filter((s) => mine.has(s.id)).map((s) => s.resourceId));

    // a decided request is a read-only record; an open one needs an active share that still names this client
    const usable = rows.filter((r) => {
      const v = versionOf(r);
      return !!v && (DECIDED.has(r.request.status) || sharedVersions.has(v));
    });
    if (usable.length === 0) return out;
    const [versions, posts, decisions] = await Promise.all([
      tx.contentVersion.findMany({
        where: { organizationId: org, id: { in: usable.map((r) => versionOf(r)!) } },
      }),
      tx.contentPost.findMany({
        where: { organizationId: org, id: { in: usable.map((r) => r.request.resourceId) } },
      }),
      tx.approvalDecision.findMany({
        where: {
          organizationId: org,
          actorMembershipId: actor.membershipId,
          requestId: { in: usable.map((r) => r.requestId) },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    const brands = await tx.brand.findMany({
      where: { organizationId: org, id: { in: [...new Set(posts.map((p) => p.brandId))] } },
      select: { id: true, name: true },
    });
    const settings = await tx.contentApprovalSetting.findMany({
      where: { organizationId: org, brandId: { in: [...new Set(posts.map((p) => p.brandId))] } },
      select: { brandId: true, clientRecipientIds: true },
    });
    const stillNamed = new Map(settings.map((c) => [c.brandId, c.clientRecipientIds]));
    const versionById = new Map(versions.map((v) => [v.id, v]));
    const postById = new Map(posts.map((p) => [p.id, p]));
    const brandName = new Map(brands.map((b) => [b.id, b.name]));
    const decisionOf = new Map<string, (typeof decisions)[number]>();
    for (const d of decisions) if (!decisionOf.has(d.requestId)) decisionOf.set(d.requestId, d);

    for (const row of usable) {
      if (out.has(row.requestId)) continue;
      const version = versionById.get(versionOf(row)!);
      const post = postById.get(row.request.resourceId);
      if (!version || !post || version.postId !== post.id) continue;
      const snapshot = version.snapshot as unknown as ContentSnapshot;
      const my = decisionOf.get(row.requestId);
      const decided = DECIDED.has(row.request.status);
      // a decided request is a record of THIS client's own decision, nothing else
      if (decided && !my) continue;
      // revoked from the brand's recipients (or access ended): an open request is gone for this client
      if (!decided && !(stillNamed.get(post.brandId) ?? []).includes(actor.membershipId)) continue;
      const live =
        post.revision === row.request.resourceRevision && post.currentVersionId === version.id;
      const assetByFile = new Map<string, string>();
      for (const v of snapshot.variants)
        for (const m of v.media) assetByFile.set(m.fileId, m.assetId);
      out.set(row.requestId, {
        snapshot,
        assetByFile: decided ? new Map() : assetByFile,
        record: decided,
        dto: {
          requestId: row.requestId,
          status: row.request.status,
          revision: row.request.resourceRevision,
          versionNo: version.versionNo,
          title: snapshot.title,
          brandName: brandName.get(post.brandId) ?? '',
          channels: decided
            ? []
            : snapshot.variants.map((v) => ({ provider: v.provider, accountName: v.accountName })),
          reviewable: !decided,
          requestedAt: row.request.createdAt.toISOString(),
          canDecide:
            live &&
            row.request.status === 'pending' &&
            row.step.status === 'active' &&
            row.status === 'pending',
          myDecision: my
            ? { decision: my.decision, reason: my.reason, decidedAt: my.createdAt.toISOString() }
            : null,
        },
      });
    }
    return out;
  }

  async list(actor: Actor): Promise<{ items: PortalContentItemDto[] }> {
    return this.run(actor, async (tx) => ({
      items: [...(await this.load(tx, actor)).values()]
        .map((i) => i.dto)
        .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt)),
    }));
  }

  async get(actor: Actor, requestId: string): Promise<PortalContentDetailDto> {
    return this.run(actor, async (tx) => {
      const item = (await this.load(tx, actor, requestId)).get(requestId);
      if (!item || item.record) throw notFound('Approval');
      return {
        ...item.dto,
        brief: item.snapshot.brief,
        caption: item.snapshot.caption,
        variants: item.snapshot.variants.map((v) => ({
          provider: v.provider,
          accountName: v.accountName,
          copy: v.copy,
          media: v.media.map((m) => ({
            fileId: m.fileId,
            fileName: m.fileName,
            mimeType: m.mimeType,
            sizeBytes: m.sizeBytes,
            kind: m.kind,
          })),
        })),
      };
    });
  }

  /**
   * One media file of the frozen version. The file must be in the snapshot the request froze AND pass the same
   * per-file grant staff approvers use (`content_approval_files`: exact file, open or decided requests only).
   */
  async download(actor: Actor, requestId: string, fileId: string): Promise<DownloadDto> {
    const assetId = await this.run(actor, async (tx) => {
      const item = (await this.load(tx, actor, requestId)).get(requestId);
      const asset = item?.assetByFile.get(fileId);
      if (!item || item.record || !asset) throw notFound('File');
      if (!(await this.contentApprovals.mayOpenFile(tx, actor, asset, fileId, requestId)))
        throw notFound('File');
      return asset;
    });
    return this.files.downloadShared(actor, fileId, {
      resourceType: 'media_asset',
      resourceId: assetId,
    });
  }

  async decide(
    actor: Actor,
    requestId: string,
    body: ContentDecisionBody,
  ): Promise<{ requestId: string; status: string }> {
    const result = await this.approvals.decideTrusted(
      actor,
      requestId,
      {
        decision: body.decision,
        ...(body.reason ? { reason: body.reason } : {}),
        resourceRevision: body.resourceRevision,
      },
      async (tx) => {
        // the request is locked; the client must still be addressed by an active share of its exact version
        const item = (await this.load(tx, actor, requestId)).get(requestId);
        if (!item || item.record) throw notFound('Approval');
      },
    );
    return { requestId: result.id, status: result.status };
  }
}
