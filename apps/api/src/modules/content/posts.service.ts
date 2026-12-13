import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import {
  conflict,
  notFound,
  ORG_ERROR,
  staleVersion,
  unprocessable,
} from '../organizations/errors.js';
import { ContentAccess } from './content.access.js';
import {
  assetArchived,
  assetNotInBrand,
  CONTENT_ERROR,
  ideaNotOpen,
  invalidTransition,
  postLocked,
  validationBlocked,
} from './content.errors.js';
import { ContentHooks, type ContentActor } from './content.hooks.js';
import {
  canSubmit,
  canTransition,
  isEditLocked,
  nextStatuses,
  statusAfterMaterialEdit,
  type ContentStatus,
  type TransitionActor,
} from './content.lifecycle.js';
import { pageOffset } from './content.schemas.js';
import type {
  ConvertIdeaBody,
  CreatePostBody,
  PostListQuery,
  PostTransitionBody,
  SubmitPostBody,
  UpdatePostBody,
  VariantInput,
} from './content.schemas.js';
import {
  buildSnapshot,
  canonicalJson,
  hashSnapshot,
  type ContentSnapshot,
} from './content.snapshot.js';
import {
  hasBlockingIssues,
  validateForChannels,
  type MediaKind,
  type ValidationAccount,
  type ValidationIssue,
} from './content.validation.js';
import { IdeasService, type Paged } from './ideas.service.js';

export interface MediaRefDto {
  assetId: string;
  assetVersionId: string;
  assetName: string;
  versionNo: number;
  kind: MediaKind;
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  fileStatus: string;
  usable: boolean;
  assetArchived: boolean;
}

export interface VariantDto {
  id: string;
  socialAccountId: string;
  provider: string;
  accountType: string;
  accountName: string;
  accountStatus: string;
  testMode: boolean;
  /** The variant's own copy; null inherits the post caption. */
  copy: string | null;
  effectiveCopy: string;
  mediaMode: 'inherit' | 'custom';
  effectiveMedia: MediaRefDto[];
}

export interface PostDto {
  id: string;
  brandId: string;
  campaignId: string | null;
  ideaId: string | null;
  title: string;
  brief: string | null;
  caption: string;
  status: ContentStatus;
  allowedNext: ContentStatus[];
  ownerMembershipId: string;
  dueAt: string | null;
  revision: number;
  currentVersionId: string | null;
  approvedVersionId: string | null;
  canWrite: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PostSummaryDto extends PostDto {
  targets: { socialAccountId: string; provider: string }[];
}

export interface PostDetailDto extends PostDto {
  media: MediaRefDto[];
  variants: VariantDto[];
  issues: ValidationIssue[];
}

export interface ContentVersionDto {
  id: string;
  postId: string;
  versionNo: number;
  revision: number;
  contentHash: string;
  frozenByMembershipId: string;
  createdAt: string;
  /** False once a material edit moved the post past this version. */
  current: boolean;
  snapshot?: ContentSnapshot;
}

type PostRow = {
  id: string;
  brandId: string;
  campaignId: string | null;
  ideaId: string | null;
  title: string;
  brief: string | null;
  caption: string;
  status: string;
  ownerMembershipId: string;
  dueAt: Date | null;
  revision: number;
  currentVersionId: string | null;
  approvedVersionId: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

/** The editable content of a post, in the shape that is compared to detect a material edit. */
interface Target {
  media: string[];
  variants: { socialAccountId: string; copy: string | null; custom: boolean; media: string[] }[];
}

interface Resolved {
  post: PostRow;
  variantRows: { id: string; socialAccountId: string; copy: string | null; mediaMode: string }[];
  common: MediaRefDto[];
  perVariant: Map<string, MediaRefDto[]>;
  accounts: Map<string, ValidationAccount & { displayName: string }>;
}

const LIST_LIMIT = 200;

export interface EngineTransitionOptions {
  /** `approved`: the frozen version being approved; must be the post's current one. */
  versionId?: string;
  /** `scheduled`: the revision the schedule binds to; must still be the post's revision. */
  revision?: number;
}

/**
 * Posts of the content lifecycle (task 3.2).
 *
 * - People drive: create/edit, `in_production`, `cancelled`, and submit (which freezes a version).
 * - The approval engine (3.3) and the publisher (3.6) drive the rest through {@link engineTransition}, which
 *   enforces the same state machine and binds approvals/schedules to the frozen version / revision.
 * - A material edit bumps `revision`, clears the frozen/approved version, moves the post out of review/approved/
 *   scheduled, and tells the hooks + outbox (`content.post.material_edit`) so reviews and schedules are invalidated.
 */
@Injectable()
export class PostsService {
  constructor(
    private readonly access: ContentAccess,
    private readonly ideas: IdeasService,
    private readonly hooks: ContentHooks,
  ) {}

  // ---- loading ----------------------------------------------------------------------------------------

  private toDto(actor: Actor, r: PostRow): PostDto {
    return {
      id: r.id,
      brandId: r.brandId,
      campaignId: r.campaignId,
      ideaId: r.ideaId,
      title: r.title,
      brief: r.brief,
      caption: r.caption,
      status: r.status as ContentStatus,
      allowedNext: nextStatuses(r.status as ContentStatus),
      ownerMembershipId: r.ownerMembershipId,
      dueAt: r.dueAt?.toISOString() ?? null,
      revision: r.revision,
      currentVersionId: r.currentVersionId,
      approvedVersionId: r.approvedVersionId,
      canWrite: this.access.canWrite(actor) && !isEditLocked(r.status as ContentStatus),
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  async loadReadable(tx: Tx, actor: Actor, id: string): Promise<PostRow> {
    const row = await tx.contentPost.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row) throw notFound('Post');
    await this.access.readableBrand(tx, actor, row.brandId);
    return row;
  }

  private async lock(tx: Tx, actor: ContentActor, id: string): Promise<void> {
    // the worker holds no UPDATE privilege (FOR UPDATE needs one); plan_content_system_transition locks and re-checks
    if ('system' in actor) return;
    await tx.$queryRaw`SELECT id FROM content_posts WHERE organization_id = ${actor.organizationId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  }

  /** Locks and loads a post the actor may see; the lock serializes edits, submissions and engine transitions. */
  private async loadLocked(tx: Tx, actor: Actor, id: string): Promise<PostRow> {
    const visible = await tx.contentPost.findFirst({
      where: { id, organizationId: actor.organizationId },
      select: { brandId: true },
    });
    if (!visible) throw notFound('Post');
    await this.access.readableBrand(tx, actor, visible.brandId);
    await this.lock(tx, actor, id);
    return tx.contentPost.findFirstOrThrow({ where: { id, organizationId: actor.organizationId } });
  }

  private async resolve(tx: Tx, actor: Actor, post: PostRow): Promise<Resolved> {
    const org = actor.organizationId;
    const [variantRows, refs] = await Promise.all([
      tx.contentVariant.findMany({
        where: { organizationId: org, postId: post.id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
      tx.contentMediaRef.findMany({
        where: { organizationId: org, postId: post.id },
        orderBy: [{ position: 'asc' }],
      }),
    ]);
    const versions = refs.length
      ? await tx.mediaAssetVersion.findMany({
          where: { organizationId: org, id: { in: refs.map((r) => r.assetVersionId) } },
        })
      : [];
    const [assets, files] = versions.length
      ? await Promise.all([
          tx.mediaAsset.findMany({
            where: { organizationId: org, id: { in: versions.map((v) => v.assetId) } },
          }),
          tx.storedFile.findMany({
            where: { organizationId: org, id: { in: versions.map((v) => v.fileId) } },
          }),
        ])
      : [[], []];
    const vById = new Map(versions.map((v) => [v.id, v]));
    const aById = new Map(assets.map((a) => [a.id, a]));
    const fById = new Map(files.map((f) => [f.id, f]));
    const toRef = (assetVersionId: string): MediaRefDto => {
      const v = vById.get(assetVersionId);
      const a = v ? aById.get(v.assetId) : undefined;
      const f = v ? fById.get(v.fileId) : undefined;
      if (!v || !a || !f) throw notFound('Media');
      return {
        assetId: a.id,
        assetVersionId: v.id,
        assetName: a.name,
        versionNo: v.versionNo,
        kind: a.kind as MediaKind,
        fileId: f.id,
        fileName: f.fileName,
        mimeType: f.detectedMime ?? f.declaredMime,
        sizeBytes: Number(f.sizeBytes),
        sha256: f.sha256,
        fileStatus: f.status,
        usable: f.status === 'clean',
        assetArchived: a.status !== 'active',
      };
    };
    const common: MediaRefDto[] = [];
    const perVariant = new Map<string, MediaRefDto[]>();
    for (const r of refs) {
      const dto = toRef(r.assetVersionId);
      if (r.variantId === null) common.push(dto);
      else perVariant.set(r.variantId, [...(perVariant.get(r.variantId) ?? []), dto]);
    }
    const accRows = variantRows.length
      ? await tx.socialAccount.findMany({
          where: {
            organizationId: org,
            id: { in: variantRows.map((v) => v.socialAccountId) },
          },
        })
      : [];
    const accounts = new Map(
      accRows.map((a) => [
        a.id,
        {
          id: a.id,
          provider: a.provider,
          accountType: a.accountType,
          status: a.status,
          brandId: a.brandId,
          testMode: a.testMode,
          displayName: a.displayName,
        },
      ]),
    );
    return { post, variantRows, common, perVariant, accounts };
  }

  private variantDtos(r: Resolved): VariantDto[] {
    return r.variantRows.map((v) => {
      const a = r.accounts.get(v.socialAccountId);
      const custom = v.mediaMode === 'custom';
      return {
        id: v.id,
        socialAccountId: v.socialAccountId,
        provider: a?.provider ?? '',
        accountType: a?.accountType ?? '',
        accountName: a?.displayName ?? '',
        accountStatus: a?.status ?? 'missing',
        testMode: a?.testMode ?? false,
        copy: v.copy,
        effectiveCopy: v.copy ?? r.post.caption,
        mediaMode: custom ? 'custom' : 'inherit',
        effectiveMedia: custom ? (r.perVariant.get(v.id) ?? []) : r.common,
      };
    });
  }

  private issuesOf(r: Resolved): ValidationIssue[] {
    return validateForChannels({
      brandId: r.post.brandId,
      accounts: r.accounts,
      variants: this.variantDtos(r).map((v) => ({
        socialAccountId: v.socialAccountId,
        copy: v.effectiveCopy,
        media: v.effectiveMedia.map((m) => ({
          assetId: m.assetId,
          kind: m.kind,
          sizeBytes: m.sizeBytes,
          fileStatus: m.fileStatus,
          assetArchived: m.assetArchived,
        })),
      })),
    });
  }

  private async detail(tx: Tx, actor: Actor, post: PostRow): Promise<PostDetailDto> {
    const r = await this.resolve(tx, actor, post);
    return {
      ...this.toDto(actor, post),
      media: r.common,
      variants: this.variantDtos(r),
      issues: this.issuesOf(r),
    };
  }

  // ---- reads --------------------------------------------------------------------------------------------

  async list(actor: Actor, q: PostListQuery): Promise<Paged<PostSummaryDto>> {
    this.access.assertReadPermission(actor);
    return this.access.run(actor, async (tx) => {
      if (q.brandId) await this.access.readableBrand(tx, actor, q.brandId);
      const visible = await this.access.visibleBrandIds(tx, actor);
      const where = {
        organizationId: actor.organizationId,
        ...(q.brandId
          ? { brandId: q.brandId }
          : visible === 'all'
            ? {}
            : { brandId: { in: visible } }),
        ...(q.campaignId ? { campaignId: q.campaignId } : {}),
        ...(q.ids ? { id: { in: q.ids } } : {}),
        ...(q.status === 'all' ? {} : { status: q.status }),
        ...(q.q ? { title: { contains: q.q, mode: 'insensitive' as const } } : {}),
      };
      const total = await tx.contentPost.count({ where });
      const rows = await tx.contentPost.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: pageOffset(q),
        take: q.pageSize,
      });
      const variants = rows.length
        ? await tx.contentVariant.findMany({
            where: {
              organizationId: actor.organizationId,
              postId: { in: rows.map((r) => r.id) },
            },
          })
        : [];
      const accounts = variants.length
        ? await tx.socialAccount.findMany({
            where: {
              organizationId: actor.organizationId,
              id: { in: variants.map((v) => v.socialAccountId) },
            },
            select: { id: true, provider: true },
          })
        : [];
      const prov = new Map(accounts.map((a) => [a.id, a.provider]));
      return {
        items: rows.map((r) => ({
          ...this.toDto(actor, r),
          targets: variants
            .filter((v) => v.postId === r.id)
            .map((v) => ({
              socialAccountId: v.socialAccountId,
              provider: prov.get(v.socialAccountId) ?? '',
            })),
        })),
        canWrite: this.access.canWrite(actor),
        total,
        page: q.page,
        pageSize: q.pageSize,
      };
    });
  }

  async get(actor: Actor, id: string): Promise<PostDetailDto> {
    this.access.assertReadPermission(actor);
    return this.access.run(actor, async (tx) =>
      this.detail(tx, actor, await this.loadReadable(tx, actor, id)),
    );
  }

  /** Validation of the post against its target channels, without changing anything. */
  async validate(actor: Actor, id: string): Promise<{ valid: boolean; issues: ValidationIssue[] }> {
    this.access.assertReadPermission(actor);
    return this.access.run(actor, async (tx) => {
      const post = await this.loadReadable(tx, actor, id);
      const issues = this.issuesOf(await this.resolve(tx, actor, post));
      return { valid: !hasBlockingIssues(issues), issues };
    });
  }

  private toVersionDto(
    v: {
      id: string;
      postId: string;
      versionNo: number;
      revision: number;
      contentHash: string;
      frozenByMembershipId: string;
      createdAt: Date;
      snapshot: unknown;
    },
    post: PostRow,
    withSnapshot: boolean,
  ): ContentVersionDto {
    return {
      id: v.id,
      postId: v.postId,
      versionNo: v.versionNo,
      revision: v.revision,
      contentHash: v.contentHash,
      frozenByMembershipId: v.frozenByMembershipId,
      createdAt: v.createdAt.toISOString(),
      current: post.revision === v.revision && post.currentVersionId === v.id,
      ...(withSnapshot ? { snapshot: v.snapshot as ContentSnapshot } : {}),
    };
  }

  async listVersions(actor: Actor, id: string): Promise<{ items: ContentVersionDto[] }> {
    this.access.assertReadPermission(actor);
    return this.access.run(actor, async (tx) => {
      const post = await this.loadReadable(tx, actor, id);
      const rows = await tx.contentVersion.findMany({
        where: { organizationId: actor.organizationId, postId: id },
        orderBy: { versionNo: 'desc' },
        take: LIST_LIMIT,
      });
      return { items: rows.map((v) => this.toVersionDto(v, post, false)) };
    });
  }

  /** The exact frozen copy and media of one submission (what reviewers preview). */
  async getVersion(actor: Actor, id: string, versionId: string): Promise<ContentVersionDto> {
    this.access.assertReadPermission(actor);
    return this.access.run(actor, async (tx) => {
      const post = await this.loadReadable(tx, actor, id);
      const v = await tx.contentVersion.findFirst({
        where: { id: versionId, postId: id, organizationId: actor.organizationId },
      });
      if (!v) throw notFound('Content version');
      return this.toVersionDto(v, post, true);
    });
  }

  // ---- writes -------------------------------------------------------------------------------------------

  /**
   * Checks the pinned asset versions of every scope (the common media and each custom variant): they exist, belong
   * to the brand, their asset is active, and no asset appears twice in one scope (any two versions of the same asset
   * count as a duplicate; the unique index would otherwise surface as a 500).
   */
  private async checkMedia(tx: Tx, actor: Actor, brandId: string, t: Target): Promise<void> {
    const scopes = [t.media, ...t.variants.map((v) => v.media)];
    const unique = [...new Set(scopes.flat())];
    if (unique.length === 0) return;
    const versions = await tx.mediaAssetVersion.findMany({
      where: { organizationId: actor.organizationId, id: { in: unique } },
    });
    if (versions.length !== unique.length) {
      throw unprocessable(ORG_ERROR.REFERENCE_INVALID, 'A media version does not exist', {
        field: 'media',
      });
    }
    const assetOf = new Map(versions.map((v) => [v.id, v.assetId]));
    for (const scope of scopes) {
      const assets = scope.map((id) => assetOf.get(id));
      if (new Set(assets).size !== assets.length) {
        throw unprocessable(ORG_ERROR.VALIDATION_FAILED, 'An asset is listed twice', {
          fields: { media: ['An asset can be used once per target'] },
        });
      }
    }
    const assets = await tx.mediaAsset.findMany({
      where: { organizationId: actor.organizationId, id: { in: [...new Set(assetOf.values())] } },
    });
    for (const a of assets) {
      if (a.brandId !== brandId) throw assetNotInBrand();
      if (a.status !== 'active') throw assetArchived();
    }
  }

  private async checkAccounts(tx: Tx, actor: Actor, brandId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const rows = await tx.socialAccount.findMany({
      where: { organizationId: actor.organizationId, id: { in: ids } },
      select: { id: true, brandId: true },
    });
    if (rows.length !== ids.length || rows.some((r) => r.brandId !== brandId)) {
      throw unprocessable(
        ORG_ERROR.REFERENCE_INVALID,
        'Every target must be an account assigned to the post brand',
        { field: 'variants' },
      );
    }
  }

  private async currentTarget(tx: Tx, actor: Actor, postId: string): Promise<Target> {
    const [variants, refs] = await Promise.all([
      tx.contentVariant.findMany({ where: { organizationId: actor.organizationId, postId } }),
      tx.contentMediaRef.findMany({
        where: { organizationId: actor.organizationId, postId },
        orderBy: { position: 'asc' },
      }),
    ]);
    return {
      media: refs.filter((r) => r.variantId === null).map((r) => r.assetVersionId),
      variants: variants.map((v) => ({
        socialAccountId: v.socialAccountId,
        copy: v.copy,
        custom: v.mediaMode === 'custom',
        media: refs.filter((r) => r.variantId === v.id).map((r) => r.assetVersionId),
      })),
    };
  }

  private signature(caption: string, t: Target): string {
    return canonicalJson({
      caption,
      media: t.media,
      variants: [...t.variants].sort((a, b) => a.socialAccountId.localeCompare(b.socialAccountId)),
    });
  }

  private normalizeVariants(v: VariantInput[]): Target['variants'] {
    return v.map((x) => ({
      socialAccountId: x.socialAccountId,
      copy: x.copy ?? null,
      custom: x.media != null,
      media: (x.media ?? []).map((m) => m.assetVersionId),
    }));
  }

  /** Replaces the post's variants and media references with `t`. */
  private async writeTarget(tx: Tx, actor: Actor, post: PostRow, t: Target): Promise<void> {
    const org = actor.organizationId;
    const keep = t.variants.map((v) => v.socialAccountId);
    await tx.contentMediaRef.deleteMany({ where: { organizationId: org, postId: post.id } });
    await tx.contentVariant.deleteMany({
      where: { organizationId: org, postId: post.id, socialAccountId: { notIn: keep } },
    });
    const ids = new Map<string, string>();
    for (const v of t.variants) {
      const data = { copy: v.copy, mediaMode: v.custom ? 'custom' : 'inherit' };
      const existing = await tx.contentVariant.findFirst({
        where: { organizationId: org, postId: post.id, socialAccountId: v.socialAccountId },
        select: { id: true },
      });
      const row = existing
        ? await tx.contentVariant.update({
            where: { organizationId_id: { organizationId: org, id: existing.id } },
            data,
          })
        : await tx.contentVariant.create({
            data: {
              organizationId: org,
              postId: post.id,
              socialAccountId: v.socialAccountId,
              ...data,
            },
          });
      ids.set(v.socialAccountId, row.id);
    }
    const refOf = async (
      assetVersionId: string,
      variantId: string | null,
      position: number,
    ): Promise<void> => {
      const av = await tx.mediaAssetVersion.findFirstOrThrow({
        where: { organizationId: org, id: assetVersionId },
        select: { assetId: true },
      });
      await tx.contentMediaRef.create({
        data: {
          organizationId: org,
          postId: post.id,
          variantId,
          assetId: av.assetId,
          assetVersionId,
          position,
        },
      });
    };
    for (const [i, m] of t.media.entries()) await refOf(m, null, i);
    for (const v of t.variants) {
      for (const [i, m] of v.media.entries())
        await refOf(m, ids.get(v.socialAccountId) as string, i);
    }
  }

  private async emitStatus(
    tx: Tx,
    actor: ContentActor,
    p: { id: string; brandId: string; revision: number },
    from: ContentStatus,
    to: ContentStatus,
    versionId: string | null,
  ): Promise<void> {
    if (from === to) return;
    await this.hooks.statusChange(tx, actor, {
      postId: p.id,
      brandId: p.brandId,
      revision: p.revision,
      from,
      to,
      versionId,
    });
    // a system actor's audit row and event were written by plan_content_system_transition together with the move
    if ('system' in actor) return;
    await recordChange(tx, actor, {
      operation: 'content.post.status',
      resourceType: 'content_post',
      resourceId: p.id,
      summary: { from, to, revision: p.revision },
      eventType: 'content.post.status_changed',
      payload: { postId: p.id, brandId: p.brandId, revision: p.revision, from, to, versionId },
    });
  }

  async create(actor: Actor, body: CreatePostBody): Promise<PostDetailDto> {
    return this.access.run(actor, async (tx) => {
      await this.access.writableBrand(tx, actor, body.brandId);
      await this.ideas.assertCampaign(tx, actor, body.brandId, body.campaignId);
      if (body.ownerMembershipId) await this.ideas.assertOwner(tx, actor, body.ownerMembershipId);
      if (body.ideaId) {
        const idea = await tx.contentIdea.findFirst({
          where: { id: body.ideaId, organizationId: actor.organizationId, brandId: body.brandId },
        });
        if (!idea) {
          throw unprocessable(
            ORG_ERROR.REFERENCE_INVALID,
            'The idea does not belong to the brand',
            {
              field: 'ideaId',
            },
          );
        }
        if (idea.status !== 'open') throw ideaNotOpen(idea.status);
      }
      const target: Target = {
        media: (body.media ?? []).map((m) => m.assetVersionId),
        variants: this.normalizeVariants(body.variants ?? []),
      };
      await this.checkMedia(tx, actor, body.brandId, target);
      await this.checkAccounts(
        tx,
        actor,
        body.brandId,
        target.variants.map((v) => v.socialAccountId),
      );
      const row = await tx.contentPost.create({
        data: {
          organizationId: actor.organizationId,
          brandId: body.brandId,
          campaignId: body.campaignId ?? null,
          ideaId: body.ideaId ?? null,
          title: body.title,
          brief: body.brief ?? null,
          caption: body.caption ?? '',
          ownerMembershipId: body.ownerMembershipId ?? actor.membershipId,
          dueAt: body.dueAt ? new Date(body.dueAt) : null,
          createdByMembershipId: actor.membershipId,
        },
      });
      await this.writeTarget(tx, actor, row, target);
      if (body.ideaId) {
        await tx.contentIdea.updateMany({
          where: { id: body.ideaId, organizationId: actor.organizationId },
          data: { status: 'converted' },
        });
      }
      await recordChange(tx, actor, {
        operation: 'content.post.create',
        resourceType: 'content_post',
        resourceId: row.id,
        summary: { after: { title: row.title, brandId: row.brandId, status: row.status } },
        eventType: 'content.post.created',
        payload: { postId: row.id, brandId: row.brandId },
      });
      return this.detail(tx, actor, row);
    });
  }

  async convertIdea(actor: Actor, ideaId: string, body: ConvertIdeaBody): Promise<PostDetailDto> {
    this.access.assertWritePermission(actor);
    const idea = await this.access.run(actor, (tx) => this.ideas.loadReadable(tx, actor, ideaId));
    return this.create(actor, {
      brandId: idea.brandId,
      ideaId: idea.id,
      campaignId: idea.campaignId,
      title: body.title ?? idea.title,
      brief: idea.description,
      ownerMembershipId: idea.ownerMembershipId,
    });
  }

  async update(actor: Actor, id: string, body: UpdatePostBody): Promise<PostDetailDto> {
    this.access.assertWritePermission(actor);
    return this.access.run(actor, async (tx) => {
      const before = await this.loadLocked(tx, actor, id);
      const from = before.status as ContentStatus;
      if (isEditLocked(from)) throw postLocked(from);
      if (before.version !== body.expectedVersion) throw staleVersion('Post');
      if (body.campaignId !== undefined)
        await this.ideas.assertCampaign(tx, actor, before.brandId, body.campaignId);
      if (body.ownerMembershipId) await this.ideas.assertOwner(tx, actor, body.ownerMembershipId);

      const oldTarget = await this.currentTarget(tx, actor, id);
      const target: Target = {
        media: body.media ? body.media.map((m) => m.assetVersionId) : oldTarget.media,
        variants: body.variants ? this.normalizeVariants(body.variants) : oldTarget.variants,
      };
      const caption = body.caption ?? before.caption;
      const material =
        this.signature(caption, target) !== this.signature(before.caption, oldTarget);
      if (material) {
        await this.checkMedia(tx, actor, before.brandId, target);
        await this.checkAccounts(
          tx,
          actor,
          before.brandId,
          target.variants.map((v) => v.socialAccountId),
        );
        await this.writeTarget(tx, actor, before, target);
      }
      const to = material ? statusAfterMaterialEdit(from) : from;
      const { expectedVersion, media: _m, variants: _vs, dueAt, ...plain } = body;
      const res = await tx.contentPost.updateMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
        data: {
          ...plain,
          ...(dueAt !== undefined ? { dueAt: dueAt ? new Date(dueAt) : null } : {}),
          ...(material
            ? {
                revision: before.revision + 1,
                status: to,
                currentVersionId: null,
                approvedVersionId: null,
              }
            : {}),
        },
      });
      if (res.count === 0) throw staleVersion('Post');
      const after = await tx.contentPost.findFirstOrThrow({
        where: { id, organizationId: actor.organizationId },
      });
      await recordChange(tx, actor, {
        operation: 'content.post.update',
        resourceType: 'content_post',
        resourceId: id,
        summary: { material, revision: after.revision, from, to },
        eventType: 'content.post.updated',
        payload: { postId: id, brandId: after.brandId, material },
      });
      if (material) {
        const edit = {
          postId: id,
          brandId: after.brandId,
          fromRevision: before.revision,
          toRevision: after.revision,
          fromStatus: from,
          toStatus: to,
          invalidatedVersionId: before.currentVersionId,
          reason: 'edit' as const,
        };
        await this.hooks.materialEdit(tx, actor, edit);
        await recordChange(tx, actor, {
          operation: 'content.post.material_edit',
          resourceType: 'content_post',
          resourceId: id,
          summary: { fromRevision: edit.fromRevision, toRevision: edit.toRevision },
          eventType: 'content.post.material_edit',
          payload: edit,
        });
        await this.emitStatus(tx, actor, after, from, to, null);
      }
      return this.detail(tx, actor, after);
    });
  }

  /** `in_production` (reopen / withdraw) or `cancelled`, by a person. */
  async transition(actor: Actor, id: string, body: PostTransitionBody): Promise<PostDetailDto> {
    if (body.to === 'cancelled') {
      if (!this.access.canCancel(actor)) this.access.assertWritePermission(actor);
    } else this.access.assertWritePermission(actor);
    return this.access.run(actor, async (tx) => {
      const post = await this.loadLocked(tx, actor, id);
      if (body.expectedVersion !== undefined && post.version !== body.expectedVersion)
        throw staleVersion('Post');
      const from = post.status as ContentStatus;
      if (from === body.to || !canTransition(from, body.to, 'author'))
        throw invalidTransition(from, body.to);
      const reopen = body.to === 'in_production';
      const invalidates = reopen && from !== 'draft' && from !== 'changes_requested';
      const revision = invalidates ? post.revision + 1 : post.revision;
      await tx.contentPost.update({
        where: { organizationId_id: { organizationId: actor.organizationId, id } },
        data: {
          status: body.to,
          revision,
          ...(reopen ? { currentVersionId: null, approvedVersionId: null } : {}),
        },
      });
      const after = await tx.contentPost.findFirstOrThrow({
        where: { id, organizationId: actor.organizationId },
      });
      if (invalidates) {
        const edit = {
          postId: id,
          brandId: post.brandId,
          fromRevision: post.revision,
          toRevision: revision,
          fromStatus: from,
          toStatus: body.to as ContentStatus,
          invalidatedVersionId: post.currentVersionId,
          reason: 'reopen' as const,
        };
        await this.hooks.materialEdit(tx, actor, edit);
        await recordChange(tx, actor, {
          operation: 'content.post.material_edit',
          resourceType: 'content_post',
          resourceId: id,
          summary: { fromRevision: post.revision, toRevision: revision, reason: 'reopen' },
          eventType: 'content.post.material_edit',
          payload: edit,
        });
      }
      await this.emitStatus(tx, actor, after, from, body.to, post.currentVersionId);
      return this.detail(tx, actor, after);
    });
  }

  /** Freezes the current content as a new version and sends the post to review. */
  async submit(actor: Actor, id: string, body: SubmitPostBody): Promise<PostDetailDto> {
    this.access.assertWritePermission(actor);
    return this.access.run(actor, async (tx) => {
      const post = await this.loadLocked(tx, actor, id);
      if (body.expectedVersion !== undefined && post.version !== body.expectedVersion)
        throw staleVersion('Post');
      const from = post.status as ContentStatus;
      if (!canSubmit(from)) throw invalidTransition(from, 'in_review');
      const r = await this.resolve(tx, actor, post);
      const issues = this.issuesOf(r);
      if (hasBlockingIssues(issues)) throw validationBlocked(issues);

      const variants = this.variantDtos(r);
      const snapshot = buildSnapshot({
        postId: post.id,
        brandId: post.brandId,
        revision: post.revision,
        title: post.title,
        brief: post.brief,
        caption: post.caption,
        variants: variants.map((v) => ({
          socialAccountId: v.socialAccountId,
          provider: v.provider,
          accountType: v.accountType,
          accountName: v.accountName,
          copy: v.effectiveCopy,
          media: v.effectiveMedia.map((m) => ({
            assetId: m.assetId,
            assetVersionId: m.assetVersionId,
            versionNo: m.versionNo,
            fileId: m.fileId,
            fileName: m.fileName,
            mimeType: m.mimeType,
            sizeBytes: m.sizeBytes,
            sha256: m.sha256,
            kind: m.kind,
          })),
        })),
      });
      const contentHash = hashSnapshot(snapshot);
      const last = await tx.contentVersion.aggregate({
        where: { organizationId: actor.organizationId, postId: id },
        _max: { versionNo: true },
      });
      const version = await tx.contentVersion.create({
        data: {
          organizationId: actor.organizationId,
          postId: id,
          versionNo: (last._max.versionNo ?? 0) + 1,
          revision: post.revision,
          snapshot: snapshot as never,
          contentHash,
          frozenByMembershipId: actor.membershipId,
        },
      });
      await tx.contentPost.update({
        where: { organizationId_id: { organizationId: actor.organizationId, id } },
        data: { status: 'in_review', currentVersionId: version.id },
      });
      const after = await tx.contentPost.findFirstOrThrow({
        where: { id, organizationId: actor.organizationId },
      });
      const frozen = {
        postId: id,
        brandId: post.brandId,
        versionId: version.id,
        versionNo: version.versionNo,
        revision: post.revision,
        contentHash,
      };
      await this.hooks.versionFrozen(tx, actor, frozen);
      await recordChange(tx, actor, {
        operation: 'content.version.freeze',
        resourceType: 'content_post',
        resourceId: id,
        summary: { versionNo: version.versionNo, revision: post.revision, contentHash },
        eventType: 'content.version.frozen',
        payload: { ...frozen, ...(body.note ? { note: body.note } : {}) },
      });
      await this.emitStatus(tx, actor, after, from, 'in_review', version.id);
      return this.detail(tx, actor, after);
    });
  }

  /**
   * For the approval engine (`approval`) and the publisher (`publisher`): moves a post along the state machine
   * inside the caller's transaction. Approving binds to the frozen version of the current revision; scheduling binds
   * (and the publishing claim) to the revision. A stale binding is a 409, never a silent transition. The publisher
   * worker passes a {@link SystemActor}: it holds only column-level UPDATE(status) and its audit row is written by
   * `plan_content_system_transition` (which re-validates the move on the row), as `system`.
   */
  async engineTransition(
    tx: Tx,
    actor: ContentActor,
    id: string,
    to: ContentStatus,
    by: Extract<TransitionActor, 'approval' | 'publisher'>,
    opts: EngineTransitionOptions = {},
  ): Promise<PostRow> {
    await this.lock(tx, actor, id);
    const post = await tx.contentPost.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!post) throw notFound('Post');
    const from = post.status as ContentStatus;
    if (!canTransition(from, to, by)) throw invalidTransition(from, to);
    const stale = (): never => {
      throw conflict(CONTENT_ERROR.VERSION_STALE, 'The post changed since this version was frozen');
    };
    let approvedVersionId: string | null | undefined;
    if (to === 'approved') {
      if (!opts.versionId || opts.versionId !== post.currentVersionId) stale();
      approvedVersionId = opts.versionId as string;
    }
    // schedules and the publishing claim bind to the revision they were created for (a stale job is a 409)
    if (
      (to === 'scheduled' || to === 'publishing') &&
      (opts.revision !== post.revision || !post.approvedVersionId)
    )
      stale();
    if (to === 'in_production') approvedVersionId = null;
    if ('system' in actor) {
      // the worker: one SECURITY DEFINER function does the move (re-validated on the row), the audit row and the event
      await tx.$executeRaw`SELECT plan_content_system_transition(${actor.organizationId}::uuid, ${id}::uuid, ${to}, ${opts.revision ?? null}::int, ${actor.correlationId ?? null})`;
    } else {
      await tx.contentPost.update({
        where: { organizationId_id: { organizationId: actor.organizationId, id } },
        data: {
          status: to,
          ...(approvedVersionId !== undefined ? { approvedVersionId } : {}),
          ...(to === 'in_production' ? { currentVersionId: null } : {}),
        },
      });
    }
    const after = await tx.contentPost.findFirstOrThrow({
      where: { id, organizationId: actor.organizationId },
    });
    await this.emitStatus(tx, actor, after, from, to, after.currentVersionId);
    return after;
  }
}
