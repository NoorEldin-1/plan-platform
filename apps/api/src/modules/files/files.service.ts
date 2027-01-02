import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Tx } from '@plan/database';
import {
  ObjectTooLargeError,
  UploadRejectedError,
  checkIntent,
  finalKey,
  incomingKey,
  verifyContentStream,
  type CheckedIntent,
} from '@plan/storage';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { assertNoLegalHold } from '../legal-holds/legal-hold.guard.js';
import { forbidden, notFound } from '../organizations/errors.js';
import { ProjectsService } from '../projects/projects.service.js';
import { CompletionSlots } from './completion-slots.js';
import { FileLifecycleHooks } from './files.lifecycle.js';
import { FileAuthorizerRegistry, type FileTargetAuthorizer } from './files.authorizers.js';
import { FILES_RUNTIME, type FilesRuntime } from './files.config.js';
import {
  toFileDto,
  type CompleteUploadInput,
  type DeliverableVersionDto,
  type FileDto,
  type FileRow,
  type ListFilesQuery,
  type UploadIntentInput,
  type UploadTicketDto,
} from './files.dto.js';
import {
  UploadBusyException,
  fileInUse,
  notAvailable,
  storageUnavailable,
  tooManyPending,
  unsupportedTarget,
  uploadExpired,
  uploadIncomplete,
  uploadRejected,
} from './files.errors.js';

/** `complete` is accepted this long after the upload URL expired (the upload may have finished at the last second). */
const COMPLETE_GRACE_MS = 5 * 60_000;
const LIST_LIMIT = 200;
const WITH_VERSION = { version: { select: { id: true, versionNo: true } } } as const;

export interface DownloadDto {
  url: string;
  expiresAt: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

/**
 * Files & attachments (task 2.7). The lifecycle is enforced three times: here, in the worker, and by database
 * triggers/grants (only the scan worker can mark a file clean).
 *
 *   intent    authorize on the target -> row `pending` -> presigned PUT (type and length are signed)
 *   complete  size + checksum + content type verified against the intent -> `uploaded` -> scan queued (outbox)
 *   (worker)  scanned; `clean` or `quarantined`
 *   download  authorize on the target (re-evaluated on every call), file must be `clean`, then a short-lived URL
 */
@Injectable()
export class FilesService {
  constructor(
    @Inject(FILES_RUNTIME) private readonly runtime: FilesRuntime | null,
    private readonly authorizers: FileAuthorizerRegistry,
    private readonly projects: ProjectsService,
    private readonly lifecycle: FileLifecycleHooks,
    private readonly slots: CompletionSlots,
  ) {}

  private rt(): FilesRuntime {
    if (!this.runtime) throw storageUnavailable();
    return this.runtime;
  }

  private authorizerFor(type: string): FileTargetAuthorizer | undefined {
    return this.authorizers.get(type);
  }

  // ---- 1. intent ---------------------------------------------------------------------------------

  async createUpload(actor: Actor, input: UploadIntentInput): Promise<UploadTicketDto> {
    const rt = this.rt();
    const authorizer = this.authorizerFor(input.resourceType);
    if (!authorizer) throw unsupportedTarget(input.resourceType);
    const checked = this.checkIntent(input);

    return this.projects.run(actor, async (tx) => {
      await authorizer.authorizeUpload(tx, actor, input.resourceId);

      const open = await tx.storedFile.count({
        where: {
          organizationId: actor.organizationId,
          uploadedByMembershipId: actor.membershipId,
          status: 'pending',
          expiresAt: { gt: new Date(Date.now() - COMPLETE_GRACE_MS) },
        },
      });
      if (open >= rt.policy.maxPendingPerMember)
        throw tooManyPending(rt.policy.maxPendingPerMember);

      const id = randomUUID();
      const now = new Date();
      const row = await tx.storedFile.create({
        data: {
          id,
          organizationId: actor.organizationId,
          uploadedByMembershipId: actor.membershipId,
          resourceType: input.resourceType,
          resourceId: input.resourceId,
          fileName: checked.fileName,
          declaredMime: checked.mimeType,
          sizeBytes: BigInt(checked.sizeBytes),
          sha256: checked.sha256,
          storageKey: finalKey(actor.organizationId, id),
          expiresAt: new Date(now.getTime() + rt.signedUrlTtlSeconds * 1000),
        },
      });
      await recordChange(tx, actor, {
        operation: 'file.upload.start',
        resourceType: 'file',
        resourceId: id,
        summary: {
          target: { type: input.resourceType, id: input.resourceId },
          mimeType: checked.mimeType,
          sizeBytes: checked.sizeBytes,
        },
      });
      const upload = rt.store.presignPut(incomingKey(actor.organizationId, id), {
        contentType: checked.mimeType,
        contentLength: checked.sizeBytes,
        now,
      });
      return {
        file: toFileDto(row),
        upload: {
          method: upload.method,
          url: upload.url,
          headers: upload.headers,
          expiresAt: upload.expiresAt.toISOString(),
        },
      };
    });
  }

  private checkIntent(input: UploadIntentInput): CheckedIntent {
    try {
      return checkIntent(this.rt().policy, input);
    } catch (e) {
      if (e instanceof UploadRejectedError) throw uploadRejected(e.code, e.message);
      throw e;
    }
  }

  // ---- 2. complete -------------------------------------------------------------------------------

  async completeUpload(actor: Actor, fileId: string, input: CompleteUploadInput): Promise<FileDto> {
    const rt = this.rt();

    // 2a. who may complete, and is it still open? (short transaction: no storage I/O while it is open)
    const file = await this.projects.run(actor, async (tx) => {
      const row = await this.loadOwnPending(tx, actor, fileId);
      if (row.status === 'pending' && Date.now() > row.expiresAt.getTime() + COMPLETE_GRACE_MS)
        throw uploadExpired();
      return row;
    });
    if (file.status !== 'pending') return toFileDto(file); // already completed: idempotent

    // 2b. verify what actually arrived against what was declared
    const key = incomingKey(actor.organizationId, file.id);
    const intent: CheckedIntent = {
      fileName: file.fileName,
      mimeType: file.declaredMime,
      sizeBytes: Number(file.sizeBytes),
      sha256: file.sha256,
    };
    const release = this.slots.tryAcquire(file.id);
    if (!release) throw new UploadBusyException();
    let rejection: UploadRejectedError | undefined;
    try {
      rejection = await this.verifyUploaded(rt, key, intent);
    } finally {
      release();
    }
    if (rejection) {
      await this.reject(actor, file.id, rejection.code);
      await rt.store.delete(key).catch(() => undefined); // never leave a refused object behind
      throw uploadRejected(rejection.code, rejection.message);
    }

    // 2c. record it: status, version number, audit and the scan request commit together
    return this.projects.run(actor, async (tx) => {
      await tx.$queryRaw`SELECT id FROM files WHERE organization_id = ${actor.organizationId}::uuid AND id = ${file.id}::uuid FOR UPDATE`;
      const row = await this.loadOwnPending(tx, actor, file.id);
      if (row.status !== 'pending') return toFileDto(row); // lost a race with a concurrent complete

      const updated = await tx.storedFile.update({
        where: { organizationId_id: { organizationId: actor.organizationId, id: row.id } },
        data: { status: 'uploaded', detectedMime: row.declaredMime, completedAt: new Date() },
      });

      let version: { id: string; versionNo: number } | null = null;
      if (row.resourceType === 'deliverable') {
        // The deliverable row lock serializes numbering; (deliverable, version_no) is unique as a backstop.
        await tx.$queryRaw`SELECT id FROM deliverables WHERE organization_id = ${actor.organizationId}::uuid AND id = ${row.resourceId}::uuid FOR UPDATE`;
        const last = await tx.deliverableVersion.aggregate({
          where: { organizationId: actor.organizationId, deliverableId: row.resourceId },
          _max: { versionNo: true },
        });
        const created = await tx.deliverableVersion.create({
          data: {
            organizationId: actor.organizationId,
            deliverableId: row.resourceId,
            versionNo: (last._max.versionNo ?? 0) + 1,
            fileId: row.id,
            note: input.note ?? null,
            createdByMembershipId: actor.membershipId,
          },
        });
        version = { id: created.id, versionNo: created.versionNo };
      }

      await this.lifecycle.onAttached(tx, actor, {
        id: row.id,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        fileName: row.fileName,
      });
      await recordChange(tx, actor, {
        operation: 'file.upload.complete',
        resourceType: 'file',
        resourceId: row.id,
        summary: {
          target: { type: row.resourceType, id: row.resourceId },
          sizeBytes: Number(row.sizeBytes),
          ...(version ? { versionNo: version.versionNo } : {}),
        },
        // The scan worker picks this up. Until it reports `clean` the file is unusable.
        eventType: 'file.scan_requested',
        payload: { fileId: row.id },
      });
      return toFileDto({ ...updated, version });
    });
  }

  /** Reads the object once, in pieces (never as a whole in memory), and says why it must be refused, if it must. */
  private async verifyUploaded(
    rt: FilesRuntime,
    key: string,
    intent: CheckedIntent,
  ): Promise<UploadRejectedError | undefined> {
    const tooLarge = () =>
      new UploadRejectedError('SIZE_EXCEEDED', 'The uploaded file is larger than allowed');
    const head = await rt.store.head(key);
    if (!head) throw uploadIncomplete();
    if (head.size > rt.policy.maxBytes) return tooLarge();
    try {
      const body = await rt.store.openStream(key, rt.policy.maxBytes);
      if (!body) throw uploadIncomplete();
      await verifyContentStream(rt.policy, intent, body);
      return undefined;
    } catch (e) {
      if (e instanceof ObjectTooLargeError) return tooLarge();
      if (e instanceof UploadRejectedError) return e;
      throw e;
    }
  }

  /** The caller's own file, after re-authorizing on its target (access may have changed since the intent). */
  private async loadOwnPending(tx: Tx, actor: Actor, fileId: string): Promise<FileRow> {
    const row = await tx.storedFile.findFirst({
      where: { id: fileId, organizationId: actor.organizationId, deletedAt: null },
      include: WITH_VERSION,
    });
    // another member's upload is indistinguishable from a missing one
    if (!row || row.uploadedByMembershipId !== actor.membershipId) throw notFound('File');
    const authorizer = this.authorizerFor(row.resourceType);
    if (!authorizer) throw notFound('File');
    await authorizer.authorizeUpload(tx, actor, row.resourceId);
    return row;
  }

  private async reject(actor: Actor, fileId: string, reason: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      await tx.storedFile.updateMany({
        where: { id: fileId, organizationId: actor.organizationId, status: 'pending' },
        data: { status: 'rejected', rejectReason: reason },
      });
      await recordChange(tx, actor, {
        operation: 'file.upload.reject',
        resourceType: 'file',
        resourceId: fileId,
        summary: { reason },
      });
    });
  }

  // ---- 3. read side ------------------------------------------------------------------------------

  /** Metadata. Files that are not clean are visible to their uploader only. */
  async get(actor: Actor, fileId: string): Promise<FileDto> {
    return this.projects.run(actor, async (tx) =>
      toFileDto(await this.loadReadable(tx, actor, fileId)),
    );
  }

  async list(actor: Actor, query: ListFilesQuery): Promise<FileDto[]> {
    const authorizer = this.authorizerFor(query.resourceType);
    if (!authorizer) throw unsupportedTarget(query.resourceType);
    return this.projects.run(actor, async (tx) => {
      await authorizer.authorizeRead(tx, actor, query.resourceId);
      const rows = await tx.storedFile.findMany({
        where: {
          organizationId: actor.organizationId,
          resourceType: query.resourceType,
          resourceId: query.resourceId,
          deletedAt: null,
          OR: [{ status: 'clean' }, { uploadedByMembershipId: actor.membershipId }],
        },
        include: WITH_VERSION,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: LIST_LIMIT,
      });
      return rows.map(toFileDto);
    });
  }

  /** Every version of a deliverable, newest first, with the state of its file (only `clean` ones can be opened). */
  async listVersions(actor: Actor, deliverableId: string): Promise<DeliverableVersionDto[]> {
    const authorizer = this.authorizerFor('deliverable');
    if (!authorizer) throw unsupportedTarget('deliverable');
    return this.projects.run(actor, async (tx) => {
      await authorizer.authorizeRead(tx, actor, deliverableId);
      const rows = await tx.deliverableVersion.findMany({
        where: { organizationId: actor.organizationId, deliverableId, file: { deletedAt: null } },
        include: { file: true },
        orderBy: { versionNo: 'desc' },
        take: LIST_LIMIT,
      });
      return rows.map((v) => ({
        id: v.id,
        deliverableId: v.deliverableId,
        versionNo: v.versionNo,
        note: v.note,
        createdByMembershipId: v.createdByMembershipId,
        createdAt: v.createdAt.toISOString(),
        file: toFileDto({ ...v.file, version: { id: v.id, versionNo: v.versionNo } }),
      }));
    });
  }

  /**
   * Authorization FIRST (on the file's target, evaluated now, not when it was uploaded), then the state check,
   * then a short-lived signed URL. The URL is built only after the transaction (and the audit row) committed.
   */
  async download(actor: Actor, fileId: string): Promise<DownloadDto> {
    const rt = this.rt();
    const row = await this.projects.run(actor, async (tx) => {
      const file = await this.loadReadable(tx, actor, fileId);
      if (file.status !== 'clean') throw notAvailable(file.status);
      await recordChange(tx, actor, {
        operation: 'file.download',
        resourceType: 'file',
        resourceId: file.id,
        summary: { target: { type: file.resourceType, id: file.resourceId } },
      });
      return file;
    });
    const { url, expiresAt } = rt.store.presignGet(finalKey(actor.organizationId, row.id), {
      fileName: row.fileName,
      contentType: row.detectedMime ?? row.declaredMime,
    });
    return {
      url,
      expiresAt: expiresAt.toISOString(),
      fileName: row.fileName,
      mimeType: row.detectedMime ?? row.declaredMime,
      sizeBytes: Number(row.sizeBytes),
    };
  }

  /**
   * Download for a caller whose right to THIS file was established by another module (the client portal: the file
   * is the exact version of a deliverable that staff shared). The file must hang off the stated resource and be
   * clean; anything else is a plain 404 (a client is never told a file exists in another state).
   */
  async downloadShared(
    actor: Actor,
    fileId: string,
    target: { resourceType: string; resourceId: string },
  ): Promise<DownloadDto> {
    const rt = this.rt();
    const row = await this.projects.run(actor, async (tx) => {
      const file = await tx.storedFile.findFirst({
        where: {
          id: fileId,
          organizationId: actor.organizationId,
          resourceType: target.resourceType,
          resourceId: target.resourceId,
          deletedAt: null,
        },
      });
      if (!file || file.status !== 'clean') throw notFound('File');
      await recordChange(tx, actor, {
        operation: 'file.download',
        resourceType: 'file',
        resourceId: file.id,
        summary: { target: { type: file.resourceType, id: file.resourceId }, via: 'client_portal' },
      });
      return file;
    });
    const { url, expiresAt } = rt.store.presignGet(finalKey(actor.organizationId, row.id), {
      fileName: row.fileName,
      contentType: row.detectedMime ?? row.declaredMime,
    });
    return {
      url,
      expiresAt: expiresAt.toISOString(),
      fileName: row.fileName,
      mimeType: row.detectedMime ?? row.declaredMime,
      sizeBytes: Number(row.sizeBytes),
    };
  }

  // ---- 4. delete ---------------------------------------------------------------------------------

  /**
   * Hides the file from everyone; the row stays for the audit trail and the numbering of versions. Refused while
   * something still relies on it: a client share, work handed in with a task, an output of a stage, a legal hold.
   */
  async remove(actor: Actor, fileId: string): Promise<void> {
    await this.projects.run(actor, async (tx) => {
      const organizationId = actor.organizationId;
      await tx.$queryRaw`SELECT id FROM files WHERE organization_id = ${organizationId}::uuid AND id = ${fileId}::uuid FOR UPDATE`;
      const file = await this.loadReadable(tx, actor, fileId);
      const authorizer = this.authorizerFor(file.resourceType);
      if (!authorizer?.authorizeDelete) throw forbidden();
      const { projectId } = await authorizer.authorizeDelete(tx, actor, file.resourceId);

      const uploader = await tx.membership.findFirst({
        where: { id: file.uploadedByMembershipId, organizationId },
        select: { userId: true },
      });
      await assertNoLegalHold(tx, organizationId, { projectId, userIds: [uploader?.userId] });
      if (await tx.taskSubmissionItem.count({ where: { organizationId, fileId } }))
        throw fileInUse('task_submission');
      if (await tx.stageOutput.count({ where: { organizationId, fileId } }))
        throw fileInUse('stage_output');
      if (await tx.projectProfileItem.count({ where: { organizationId, fileId } }))
        throw fileInUse('profile_item');
      if (
        file.version &&
        (await tx.clientShare.count({
          where: {
            organizationId,
            resourceType: 'deliverable',
            resourceId: file.resourceId,
            revision: file.version.versionNo,
            unsharedAt: null,
          },
        }))
      )
        throw fileInUse('client_share');

      await tx.storedFile.update({
        where: { organizationId_id: { organizationId, id: file.id } },
        data: { deletedAt: new Date(), deletedByMembershipId: actor.membershipId },
      });
      await recordChange(tx, actor, {
        operation: 'file.delete',
        resourceType: 'file',
        resourceId: file.id,
        summary: {
          target: { type: file.resourceType, id: file.resourceId },
          before: { fileName: file.fileName, sizeBytes: Number(file.sizeBytes) },
          ...(file.version ? { versionNo: file.version.versionNo } : {}),
        },
      });
    });
  }

  /**
   * 404 for: unknown id, another organization's id (RLS + explicit org filter), a target the caller cannot see,
   * and a not-yet-clean (or refused, or quarantined) file that is not the caller's own.
   */
  private async loadReadable(tx: Tx, actor: Actor, fileId: string): Promise<FileRow> {
    const row = await tx.storedFile.findFirst({
      where: { id: fileId, organizationId: actor.organizationId, deletedAt: null },
      include: WITH_VERSION,
    });
    if (!row) throw notFound('File');
    const authorizer = this.authorizerFor(row.resourceType);
    if (!authorizer) throw notFound('File');
    try {
      await authorizer.authorizeRead(tx, actor, row.resourceId, row.id);
    } catch (e) {
      // "you may not read this resource" must not reveal that the file exists
      if ((e as { getStatus?: () => number }).getStatus?.() === 403) throw notFound('File');
      throw e;
    }
    // a not-yet-clean file is the uploader's business only (others get 404, not "not available")
    if (row.status !== 'clean' && row.uploadedByMembershipId !== actor.membershipId)
      throw notFound('File');
    return row;
  }
}
