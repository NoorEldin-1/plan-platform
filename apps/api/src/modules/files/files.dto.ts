import type { StoredFile } from '@plan/database';
import { z } from 'zod';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

export const uploadIntentInput = z.object({
  resourceType: z.string().regex(/^[a-z][a-z_]{0,39}$/),
  resourceId: uuid,
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(3).max(100),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().length(64),
});
export type UploadIntentInput = z.infer<typeof uploadIntentInput>;

export const completeUploadInput = z.object({
  /** Free text kept with the new deliverable version. */
  note: z.string().trim().max(500).optional(),
});
export type CompleteUploadInput = z.infer<typeof completeUploadInput>;

export const listFilesQuery = z.object({
  resourceType: z.string().regex(/^[a-z][a-z_]{0,39}$/),
  resourceId: uuid,
});
export type ListFilesQuery = z.infer<typeof listFilesQuery>;

export type FileStatus = 'pending' | 'uploaded' | 'clean' | 'quarantined' | 'rejected';

export interface FileDto {
  id: string;
  resourceType: string;
  resourceId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  status: FileStatus;
  /** True only for `clean` files: the only ones that can be downloaded or referenced by a submission. */
  usable: boolean;
  uploadedByMembershipId: string;
  createdAt: string;
  completedAt: string | null;
  scannedAt: string | null;
  version: { id: string; versionNo: number } | null;
}

export interface DeliverableVersionDto {
  id: string;
  deliverableId: string;
  versionNo: number;
  note: string | null;
  createdByMembershipId: string;
  createdAt: string;
  file: FileDto;
}

export interface UploadTicketDto {
  file: FileDto;
  upload: {
    method: 'PUT';
    url: string;
    /** Send exactly these headers with the body (they are part of the signature). */
    headers: Record<string, string>;
    expiresAt: string;
  };
}

export type FileRow = StoredFile & { version?: { id: string; versionNo: number } | null };

export function toFileDto(row: FileRow): FileDto {
  return {
    id: row.id,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    fileName: row.fileName,
    mimeType: row.detectedMime ?? row.declaredMime,
    sizeBytes: Number(row.sizeBytes),
    sha256: row.sha256,
    status: row.status as FileStatus,
    usable: row.status === 'clean',
    uploadedByMembershipId: row.uploadedByMembershipId,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
    scannedAt: row.scannedAt?.toISOString() ?? null,
    version: row.version ?? null,
  };
}
