'use server';

import { getFilesApi } from '../../../lib/api/files.server';
import type { FileItem } from '../../../lib/api/files';
import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type { DocumentKind, Folder, KnowledgeDocumentDetail } from '../../../lib/api/knowledge';
import { getKnowledgeApi } from '../../../lib/api/workspace.server';

/** Server actions behind the knowledge screens: they run with the session's token; the API re-checks everything. */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getKnowledgeApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getKnowledgeApi()));

export async function createFolderAction(input: {
  name: string;
  parentId?: string | null;
  departmentId?: string | null;
}): Promise<ActionResult<Folder>> {
  return run((api) => api.createFolder(input));
}

/** Id and title of the pages the caller may read, for pickers. */
export async function listDocumentTitlesAction(): Promise<
  ActionResult<{ id: string; title: string }[]>
> {
  return run(async (api) =>
    (await api.listDocuments()).items.map((d) => ({ id: d.id, title: d.title })),
  );
}

export async function createDocumentAction(input: {
  title: string;
  kind: DocumentKind;
  folderId?: string | null;
  body?: unknown;
}): Promise<ActionResult<KnowledgeDocumentDetail>> {
  return run((api) => api.createDocument(input));
}

export async function updateDocumentAction(
  id: string,
  input: { expectedVersion: number; title?: string; body?: unknown },
): Promise<ActionResult<KnowledgeDocumentDetail>> {
  return run((api) => api.updateDocument(id, input));
}

export async function transitionDocumentAction(
  id: string,
  expectedVersion: number,
  step: 'submit' | 'approve' | 'reject' | 'archive' | 'revise',
  note?: string | null,
): Promise<ActionResult<KnowledgeDocumentDetail>> {
  return run((api) => {
    if (step === 'submit') return api.submit(id, expectedVersion);
    if (step === 'archive') return api.archive(id, expectedVersion);
    if (step === 'revise') return api.revise(id, expectedVersion);
    return api.review(id, { expectedVersion, decision: step, note: note ?? null });
  });
}

/** Attachments of a document (the files module re-checks that the caller may read the document). */
export async function listDocumentFilesAction(
  documentId: string,
): Promise<ActionResult<FileItem[]>> {
  return toActionResult(async () =>
    (await getFilesApi()).listFiles({ resourceType: 'knowledge_document', resourceId: documentId }),
  );
}
