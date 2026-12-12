import { z } from 'zod';

const id = z.guid().transform((s) => s.toLowerCase());

export const DOCUMENT_KINDS = ['document', 'article'] as const;
export const DOCUMENT_STATUSES = ['draft', 'in_review', 'published', 'archived'] as const;

export const createFolderBody = z.strictObject({
  name: z.string().trim().min(1).max(120),
  parentId: id.nullish(),
  /** Only for top-level folders; a sub-folder always takes its parent's department. */
  departmentId: id.nullish(),
});
export type CreateFolderBody = z.output<typeof createFolderBody>;

export const updateFolderBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: z.string().trim().min(1).max(120),
});
export type UpdateFolderBody = z.output<typeof updateFolderBody>;

export const deleteVersionQuery = z.strictObject({
  expectedVersion: z.coerce.number().int().min(1),
});
export type DeleteVersionQuery = z.output<typeof deleteVersionQuery>;

/** A Tiptap document; the service sanitizes it with the same allow-list as comments. */
const richBody = z.record(z.string(), z.unknown());

export const createDocumentBody = z.strictObject({
  title: z.string().trim().min(1).max(200),
  kind: z.enum(DOCUMENT_KINDS).default('document'),
  folderId: id.nullish(),
  body: richBody.nullish(),
});
export type CreateDocumentBody = z.output<typeof createDocumentBody>;

export const updateDocumentBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: z.string().trim().min(1).max(200).optional(),
  body: richBody.nullable().optional(),
  folderId: id.nullable().optional(),
});
export type UpdateDocumentBody = z.output<typeof updateDocumentBody>;

export const documentListQuery = z.strictObject({
  folderId: id.optional(),
  /** `root` lists documents that sit in no folder. */
  root: z.enum(['1']).optional(),
  kind: z.enum(DOCUMENT_KINDS).optional(),
  status: z.enum([...DOCUMENT_STATUSES, 'all']).default('all'),
});
export type DocumentListQuery = z.output<typeof documentListQuery>;

export const submitBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  reviewerMembershipId: id.nullish(),
});
export type SubmitBody = z.output<typeof submitBody>;

export const reviewBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(2000).nullish(),
});
export type ReviewBody = z.output<typeof reviewBody>;

export const versionBody = z.strictObject({ expectedVersion: z.number().int().min(1) });
export type VersionBody = z.output<typeof versionBody>;

export const searchQuery = z.strictObject({
  q: z.string().trim().min(1).max(200),
  kind: z.enum(DOCUMENT_KINDS).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type SearchQuery = z.output<typeof searchQuery>;
