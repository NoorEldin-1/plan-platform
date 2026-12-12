/**
 * API client for comments, mentions and activity (task 2.8). Pure module: it talks to the REST API through the
 * same injected transport as the other clients, so it is unit-testable. Server wiring is `comments.server.ts`.
 */
import type {
  ActivityItemDto,
  CommentDto,
  CommentPageDto,
  CommentRevisionDto,
  MentionCandidateDto,
  RichDoc,
} from '@plan/validation';
import { OrgApiError, type OrgTransport } from './org';

export type {
  ActivityItemDto as ActivityItem,
  CommentDto as Comment,
  CommentPageDto as CommentPage,
  CommentRevisionDto as CommentRevision,
  MentionCandidateDto as MentionCandidate,
  RichDoc,
};
export type { CommentThreadDto as CommentThread } from '@plan/validation';

export interface ActivityPage {
  items: ActivityItemDto[];
  nextCursor: string | null;
}

export interface ResourceRef {
  resourceType: string;
  resourceId: string;
}

export interface CommentsApi {
  listComments(ref: ResourceRef, q?: { cursor?: string; limit?: number }): Promise<CommentPageDto>;
  createComment(ref: ResourceRef, body: RichDoc, parentId?: string): Promise<CommentDto>;
  updateComment(id: string, body: RichDoc, expectedVersion?: number): Promise<CommentDto>;
  deleteComment(id: string): Promise<void>;
  commentHistory(id: string): Promise<CommentRevisionDto[]>;
  mentionCandidates(ref: ResourceRef, q: string): Promise<MentionCandidateDto[]>;
  projectActivity(
    projectId: string,
    q?: { cursor?: string; limit?: number },
  ): Promise<ActivityPage>;
  resourceActivity(
    ref: ResourceRef,
    q?: { cursor?: string; limit?: number },
  ): Promise<ActivityPage>;
}

function qs(params: Record<string, string | number | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== '');
  if (entries.length === 0) return '';
  return `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}`;
}

export function createHttpCommentsApi(transport: OrgTransport): CommentsApi {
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
    listComments: (ref, q = {}) => call('GET', `/comments${qs({ ...ref, ...q })}`),
    createComment: (ref, body, parentId) =>
      call('POST', '/comments', { ...ref, body, ...(parentId ? { parentId } : {}) }),
    updateComment: (cid, body, expectedVersion) =>
      call('PATCH', `/comments/${id(cid)}`, {
        body,
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      }),
    deleteComment: async (cid) => {
      await call('DELETE', `/comments/${id(cid)}`);
    },
    commentHistory: (cid) => call('GET', `/comments/${id(cid)}/history`),
    mentionCandidates: (ref, q) => call('GET', `/comments/mention-candidates${qs({ ...ref, q })}`),
    projectActivity: (pid, q = {}) => call('GET', `/projects/${id(pid)}/activity${qs(q)}`),
    resourceActivity: (ref, q = {}) => call('GET', `/activity${qs({ ...ref, ...q })}`),
  };
}
