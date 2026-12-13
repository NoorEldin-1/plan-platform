import { Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import { toFileDto, type FileDto } from '../files/files.dto.js';
import type { AttachedFile } from '../files/files.lifecycle.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { notFound, staleVersion } from '../organizations/errors.js';
import { ContentAccess } from './content.access.js';
import type { Paged } from './ideas.service.js';
import { MediaReadGrants } from './media.read-grants.js';
import { assetArchived, mediaKindMismatch } from './content.errors.js';
import { pageOffset } from './content.schemas.js';
import type { AssetListQuery, CreateAssetBody, UpdateAssetBody } from './content.schemas.js';
import { kindOfMime } from './content.validation.js';

export const MEDIA_RESOURCE_TYPE = 'media_asset';

export interface AssetVersionDto {
  id: string;
  versionNo: number;
  createdByMembershipId: string;
  createdAt: string;
  file: FileDto;
}

export interface AssetDto {
  id: string;
  brandId: string;
  name: string;
  kind: 'image' | 'video' | 'document';
  status: 'active' | 'archived';
  versionCount: number;
  latestVersion: AssetVersionDto | null;
  canWrite: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface AssetDetailDto extends AssetDto {
  versions: AssetVersionDto[];
}

type AssetRow = {
  id: string;
  brandId: string;
  name: string;
  kind: string;
  status: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * The media library (task 3.2): brand-scoped assets whose versions are scanned files of the files module
 * (resource type `media_asset`). A version exists once its upload completed; it is usable (publishable,
 * referenced by a frozen submission) only when the scan marked the file clean.
 */
@Injectable()
export class MediaService {
  constructor(
    private readonly access: ContentAccess,
    private readonly readGrants: MediaReadGrants,
  ) {}

  private async versionsOf(
    tx: Tx,
    actor: Actor,
    assetIds: string[],
  ): Promise<Map<string, AssetVersionDto[]>> {
    const out = new Map<string, AssetVersionDto[]>();
    if (assetIds.length === 0) return out;
    const versions = await tx.mediaAssetVersion.findMany({
      where: { organizationId: actor.organizationId, assetId: { in: assetIds } },
      orderBy: [{ versionNo: 'desc' }],
    });
    const files = await tx.storedFile.findMany({
      where: { organizationId: actor.organizationId, id: { in: versions.map((v) => v.fileId) } },
    });
    const byId = new Map(files.map((f) => [f.id, f]));
    for (const v of versions) {
      const file = byId.get(v.fileId);
      if (!file) continue;
      const list = out.get(v.assetId) ?? [];
      list.push({
        id: v.id,
        versionNo: v.versionNo,
        createdByMembershipId: v.createdByMembershipId,
        createdAt: v.createdAt.toISOString(),
        file: toFileDto({ ...file, version: null }),
      });
      out.set(v.assetId, list);
    }
    return out;
  }

  private toDto(actor: Actor, row: AssetRow, versions: AssetVersionDto[]): AssetDto {
    return {
      id: row.id,
      brandId: row.brandId,
      name: row.name,
      kind: row.kind as AssetDto['kind'],
      status: row.status as AssetDto['status'],
      versionCount: versions.length,
      latestVersion: versions[0] ?? null,
      canWrite: this.access.canWrite(actor),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /** The asset when its brand is visible (404 otherwise). */
  async loadReadable(tx: Tx, actor: Actor, id: string): Promise<AssetRow> {
    const row = await tx.mediaAsset.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row) throw notFound('Media asset');
    await this.access.readableBrand(tx, actor, row.brandId);
    return row;
  }

  async list(actor: Actor, q: AssetListQuery): Promise<Paged<AssetDto>> {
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
        ...(q.kind ? { kind: q.kind } : {}),
        ...(q.status === 'all' ? {} : { status: q.status }),
        ...(q.q ? { name: { contains: q.q, mode: 'insensitive' as const } } : {}),
      };
      const total = await tx.mediaAsset.count({ where });
      const rows = await tx.mediaAsset.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: pageOffset(q),
        take: q.pageSize,
      });
      const versions = await this.versionsOf(
        tx,
        actor,
        rows.map((r) => r.id),
      );
      return {
        items: rows.map((r) => this.toDto(actor, r, versions.get(r.id) ?? [])),
        canWrite: this.access.canWrite(actor),
        total,
        page: q.page,
        pageSize: q.pageSize,
      };
    });
  }

  async get(actor: Actor, id: string): Promise<AssetDetailDto> {
    this.access.assertReadPermission(actor);
    return this.access.run(actor, async (tx) => {
      const row = await this.loadReadable(tx, actor, id);
      const versions = (await this.versionsOf(tx, actor, [id])).get(id) ?? [];
      return { ...this.toDto(actor, row, versions), versions };
    });
  }

  async create(actor: Actor, body: CreateAssetBody): Promise<AssetDetailDto> {
    return this.access.run(actor, async (tx) => {
      await this.access.writableBrand(tx, actor, body.brandId);
      const row = await tx.mediaAsset.create({
        data: {
          organizationId: actor.organizationId,
          brandId: body.brandId,
          name: body.name,
          kind: body.kind,
          createdByMembershipId: actor.membershipId,
        },
      });
      await recordChange(tx, actor, {
        operation: 'media.asset.create',
        resourceType: 'media_asset',
        resourceId: row.id,
        summary: { after: { name: row.name, kind: row.kind, brandId: row.brandId } },
        eventType: 'content.media.asset_created',
      });
      return { ...this.toDto(actor, row, []), versions: [] };
    });
  }

  async update(actor: Actor, id: string, body: UpdateAssetBody): Promise<AssetDetailDto> {
    this.access.assertWritePermission(actor);
    return this.access.run(actor, async (tx) => {
      const before = await this.loadReadable(tx, actor, id);
      const { expectedVersion, ...changes } = body;
      const res = await tx.mediaAsset.updateMany({
        where: { id, organizationId: actor.organizationId, version: expectedVersion },
        data: changes,
      });
      if (res.count === 0) throw staleVersion('Media asset');
      const after = await tx.mediaAsset.findUniqueOrThrow({ where: { id } });
      await recordChange(tx, actor, {
        operation: 'media.asset.update',
        resourceType: 'media_asset',
        resourceId: id,
        summary: {
          before: { name: before.name, status: before.status },
          after: { name: after.name, status: after.status },
        },
        eventType: 'content.media.asset_updated',
      });
      const versions = (await this.versionsOf(tx, actor, [id])).get(id) ?? [];
      return { ...this.toDto(actor, after, versions), versions };
    });
  }

  // ---- files module integration ---------------------------------------------------------------------

  /** Reading files of an asset follows the asset's brand visibility (+ `social.read`). */
  async authorizeFileRead(tx: Tx, actor: Actor, assetId: string, fileId?: string): Promise<void> {
    try {
      await this.loadReadable(tx, actor, assetId);
    } catch (e) {
      // an approver of a frozen version may open that version's exact files without seeing the brand; listing an
      // asset (no file) is never granted
      if (fileId && (await this.readGrants.allows(tx, actor, assetId, fileId))) return;
      throw e;
    }
  }

  /** Uploading a new version needs `social.create_content`, brand visibility and an active asset. */
  async authorizeFileUpload(tx: Tx, actor: Actor, assetId: string): Promise<void> {
    this.access.assertWritePermission(actor);
    const row = await this.loadReadable(tx, actor, assetId);
    if (row.status !== 'active') throw assetArchived();
  }

  /**
   * An upload of this asset completed: the next version number is assigned under the asset row lock (numbering is
   * gap-free and race-free; (asset, version_no) is unique as a backstop). A file of the wrong kind aborts the
   * completion (422), so the library never holds a video under an image asset.
   */
  async onFileAttached(tx: Tx, actor: Actor, file: AttachedFile): Promise<void> {
    if (file.resourceType !== MEDIA_RESOURCE_TYPE) return;
    await tx.$queryRaw`SELECT id FROM media_assets WHERE organization_id = ${actor.organizationId}::uuid AND id = ${file.resourceId}::uuid FOR UPDATE`;
    const asset = await tx.mediaAsset.findFirst({
      where: { id: file.resourceId, organizationId: actor.organizationId },
    });
    if (!asset) throw notFound('Media asset');
    if (asset.status !== 'active') throw assetArchived();
    const stored = await tx.storedFile.findFirst({
      where: { id: file.id, organizationId: actor.organizationId },
      select: { declaredMime: true },
    });
    const got = kindOfMime(stored?.declaredMime ?? '');
    if (got !== asset.kind) throw mediaKindMismatch(asset.kind, got);
    const last = await tx.mediaAssetVersion.aggregate({
      where: { organizationId: actor.organizationId, assetId: asset.id },
      _max: { versionNo: true },
    });
    const created = await tx.mediaAssetVersion.create({
      data: {
        organizationId: actor.organizationId,
        assetId: asset.id,
        versionNo: (last._max.versionNo ?? 0) + 1,
        fileId: file.id,
        createdByMembershipId: actor.membershipId,
      },
    });
    await recordChange(tx, actor, {
      operation: 'media.version.create',
      resourceType: 'media_asset',
      resourceId: asset.id,
      summary: { versionNo: created.versionNo, fileId: file.id },
      eventType: 'content.media.version_added',
      payload: { assetId: asset.id, versionId: created.id, versionNo: created.versionNo },
    });
  }
}
