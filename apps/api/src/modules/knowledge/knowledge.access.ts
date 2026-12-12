/** Who may see a knowledge document (task 3.13). Pure: the caller resolves the scope-aware permissions. */

export type DocumentStatus = 'draft' | 'in_review' | 'published' | 'archived';

export interface DocumentVisibilityInput {
  /** `knowledge.read` at the document's department (or organization when it has none). */
  canRead: boolean;
  /** `knowledge.manage` at the same scope. */
  canManage: boolean;
  status: DocumentStatus;
  isAuthor: boolean;
  isReviewer: boolean;
}

/**
 * Published documents are visible to everyone who may read the scope. Drafts, documents in review and archived ones
 * are visible only to their author, their designated reviewer and managers of the scope.
 */
export function canSeeDocument(i: DocumentVisibilityInput): boolean {
  if (!i.canRead) return false;
  if (i.status === 'published') return true;
  return i.canManage || i.isAuthor || i.isReviewer;
}
