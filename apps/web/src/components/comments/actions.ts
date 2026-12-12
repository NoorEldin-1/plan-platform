'use server';

import type {
  ActivityPage,
  Comment,
  CommentPage,
  CommentRevision,
  MentionCandidate,
  ResourceRef,
  RichDoc,
} from '../../lib/api/comments';
import { getCommentsApi } from '../../lib/api/comments.server';
import { toActionResult, type ActionResult } from '../../lib/api/org';

/** Server actions behind the comment components: run with the session's token; the API re-checks everything. */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getCommentsApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getCommentsApi()));

export async function listCommentsAction(
  ref: ResourceRef,
  cursor?: string,
): Promise<ActionResult<CommentPage>> {
  return run((api) => api.listComments(ref, cursor ? { cursor } : {}));
}

export async function createCommentAction(
  ref: ResourceRef,
  body: RichDoc,
  parentId?: string,
): Promise<ActionResult<Comment>> {
  return run((api) => api.createComment(ref, body, parentId));
}

export async function updateCommentAction(
  id: string,
  body: RichDoc,
  expectedVersion?: number,
): Promise<ActionResult<Comment>> {
  return run((api) => api.updateComment(id, body, expectedVersion));
}

export async function deleteCommentAction(id: string): Promise<ActionResult<null>> {
  return run(async (api) => {
    await api.deleteComment(id);
    return null;
  });
}

export async function commentHistoryAction(id: string): Promise<ActionResult<CommentRevision[]>> {
  return run((api) => api.commentHistory(id));
}

export async function mentionCandidatesAction(
  ref: ResourceRef,
  q: string,
): Promise<ActionResult<MentionCandidate[]>> {
  return run((api) => api.mentionCandidates(ref, q));
}

export async function projectActivityAction(
  projectId: string,
  cursor?: string,
): Promise<ActionResult<ActivityPage>> {
  return run((api) => api.projectActivity(projectId, cursor ? { cursor } : {}));
}
