/**
 * API client for files, attachments and deliverable versions (task 2.7). Pure module over the injected transport
 * (unit-testable); server wiring is `files.server.ts`. The browser PUTs the bytes to the presigned URL itself.
 */
import { OrgApiError, type OrgTransport } from './org';

export type FileStatus = 'pending' | 'uploaded' | 'clean' | 'quarantined' | 'rejected';

export interface FileItem {
  id: string;
  resourceType: string;
  resourceId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  status: FileStatus;
  /** True only for clean files: the only ones that can be downloaded. */
  usable: boolean;
  uploadedByMembershipId: string;
  createdAt: string;
  completedAt: string | null;
  scannedAt: string | null;
  version: { id: string; versionNo: number } | null;
}

export interface DeliverableVersion {
  id: string;
  deliverableId: string;
  versionNo: number;
  note: string | null;
  createdByMembershipId: string;
  createdAt: string;
  file: FileItem;
}

export interface UploadTicket {
  file: FileItem;
  upload: { method: 'PUT'; url: string; headers: Record<string, string>; expiresAt: string };
}

export interface DownloadLink {
  url: string;
  expiresAt: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface UploadIntent {
  resourceType: string;
  resourceId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

export interface FilesApi {
  createUpload(intent: UploadIntent): Promise<UploadTicket>;
  completeUpload(fileId: string, note?: string): Promise<FileItem>;
  getFile(fileId: string): Promise<FileItem>;
  listFiles(ref: { resourceType: string; resourceId: string }): Promise<FileItem[]>;
  listVersions(deliverableId: string): Promise<DeliverableVersion[]>;
  downloadLink(fileId: string): Promise<DownloadLink>;
  deleteFile(fileId: string): Promise<void>;
}

export function createHttpFilesApi(transport: OrgTransport): FilesApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    const e = (
      res.body as { error?: { code?: string; message?: string; details?: unknown } } | undefined
    )?.error;
    throw new OrgApiError(
      res.status,
      e?.code ?? `HTTP_${res.status}`,
      e?.message ?? 'Request failed',
      e?.details,
    );
  }
  const id = (v: string) => encodeURIComponent(v);
  return {
    createUpload: (intent) => call('POST', '/files/uploads', intent),
    completeUpload: (fileId, note) =>
      call('POST', `/files/${id(fileId)}/complete`, note ? { note } : {}),
    getFile: (fileId) => call('GET', `/files/${id(fileId)}`),
    listFiles: async (ref) =>
      (
        await call<{ items: FileItem[] }>(
          'GET',
          `/files?${new URLSearchParams({ resourceType: ref.resourceType, resourceId: ref.resourceId }).toString()}`,
        )
      ).items,
    listVersions: async (deliverableId) =>
      (
        await call<{ items: DeliverableVersion[] }>(
          'GET',
          `/files/deliverables/${id(deliverableId)}/versions`,
        )
      ).items,
    downloadLink: (fileId) => call('GET', `/files/${id(fileId)}/download`),
    deleteFile: async (fileId) => {
      await call('DELETE', `/files/${id(fileId)}`);
    },
  };
}

/** Hex SHA-256 of the file (Web Crypto: available in secure contexts, i.e. https and localhost). */
export async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Why a file could not be deleted: a key of `files.delete.errors`. */
export function deleteErrorKey(error: { code: string; details?: unknown }) {
  const usedBy = (error.details as { usedBy?: string } | undefined)?.usedBy;
  if (error.code === 'FILE_IN_USE') {
    if (usedBy === 'client_share') return 'shared';
    if (usedBy === 'task_submission') return 'submitted';
    if (usedBy === 'stage_output') return 'linked';
    if (usedBy === 'profile_item') return 'inProfile';
  }
  if (error.code === 'LEGAL_HOLD_ACTIVE') return 'held';
  if (error.code === 'FORBIDDEN') return 'forbidden';
  return 'failed';
}

export type UploadErrorKind =
  'type' | 'empty' | 'size' | 'extension' | 'rejected' | 'quarantined' | 'network';

/** Maps an API error code to what the upload component tells the user. */
export function uploadErrorKind(code: string): UploadErrorKind {
  if (code === 'FILE_TYPE_NOT_ALLOWED') return 'type';
  if (code === 'FILE_SIZE_EXCEEDED' || code === 'FILE_SIZE_INVALID') return 'size';
  if (code === 'FILE_EXTENSION_MISMATCH') return 'extension';
  if (code.startsWith('FILE_')) return 'rejected';
  return 'network';
}
