'use server';

import type {
  DeliverableVersion,
  DownloadLink,
  FileItem,
  UploadIntent,
  UploadTicket,
} from '../../lib/api/files';
import { getFilesApi } from '../../lib/api/files.server';
import { toActionResult, type ActionResult } from '../../lib/api/org';

/** Server actions behind the file components: run with the session's token; the API re-checks everything. */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getFilesApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getFilesApi()));

export async function createUploadAction(
  intent: UploadIntent,
): Promise<ActionResult<UploadTicket>> {
  return run((api) => api.createUpload(intent));
}

export async function completeUploadAction(
  fileId: string,
  note?: string,
): Promise<ActionResult<FileItem>> {
  return run((api) => api.completeUpload(fileId, note));
}

export async function listFilesAction(ref: {
  resourceType: string;
  resourceId: string;
}): Promise<ActionResult<FileItem[]>> {
  return run((api) => api.listFiles(ref));
}

export async function getFileAction(fileId: string): Promise<ActionResult<FileItem>> {
  return run((api) => api.getFile(fileId));
}

export async function listVersionsAction(
  deliverableId: string,
): Promise<ActionResult<DeliverableVersion[]>> {
  return run((api) => api.listVersions(deliverableId));
}

export async function downloadLinkAction(fileId: string): Promise<ActionResult<DownloadLink>> {
  return run((api) => api.downloadLink(fileId));
}

export async function deleteFileAction(fileId: string): Promise<ActionResult<void>> {
  return run((api) => api.deleteFile(fileId));
}
