import { z } from 'zod';
import { uuid } from '../org/index.js';

export * from './rich-text.js';

// ---------------------------------------------------------------------------
// Comments & activity (task 2.8)
// ---------------------------------------------------------------------------

export const COMMENT_RESOURCE_TYPES = ['project', 'deliverable'] as const;

const resourceType = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

/** The body is validated structurally here and rebuilt by `sanitizeRichText` in the service. */
const body = z.looseObject({ type: z.literal('doc'), content: z.array(z.unknown()).max(2000) });

export const createComment = z.object({
  resourceType,
  resourceId: uuid,
  body,
  parentId: uuid.optional(),
});
export type CreateCommentInput = z.infer<typeof createComment>;

export const updateComment = z.object({
  body,
  /** Optimistic concurrency: the version the editor started from. */
  expectedVersion: z.number().int().min(1).optional(),
});
export type UpdateCommentInput = z.infer<typeof updateComment>;

export const commentListQuery = z.object({
  resourceType,
  resourceId: uuid,
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(512).optional(),
});
export type CommentListQuery = z.infer<typeof commentListQuery>;

export const mentionCandidatesQuery = z.object({
  resourceType,
  resourceId: uuid,
  q: z.string().trim().max(80).default(''),
});
export type MentionCandidatesQuery = z.infer<typeof mentionCandidatesQuery>;

export const activityQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().min(1).max(512).optional(),
});
export type ActivityQuery = z.infer<typeof activityQuery>;

export interface CommentDto {
  id: string;
  resourceType: string;
  resourceId: string;
  parentId: string | null;
  author: { userId: string; displayName: string } | null;
  /** Sanitized Tiptap document; null once deleted. */
  body: import('./rich-text.js').RichDoc | null;
  text: string | null;
  mentions: string[];
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  version: number;
  capabilities: { edit: boolean; delete: boolean };
}

export interface CommentRevisionDto {
  revision: number;
  body: import('./rich-text.js').RichDoc;
  editedAt: string;
}

export interface ActivityItemDto {
  id: string;
  operation: string;
  resourceType: string;
  resourceId: string | null;
  actor: { userId: string; displayName: string } | null;
  createdAt: string;
}

export interface CommentThreadDto extends CommentDto {
  replies: CommentDto[];
}

export interface CommentPageDto {
  items: CommentThreadDto[];
  nextCursor: string | null;
}

export interface MentionCandidateDto {
  userId: string;
  displayName: string;
}
