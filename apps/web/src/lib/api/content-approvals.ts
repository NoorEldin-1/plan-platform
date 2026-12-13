/**
 * API client for content approvals (task 3.3): the exact-version preview of what an approver is asked to decide,
 * and short descriptions for inbox entries. Decisions go through the approvals client (`approvals.ts`).
 *
 * Pure module (no `server-only`, no Next imports) so it is unit-testable; server wiring is
 * `content-approvals.server.ts`.
 */
import type { ApprovalRequest } from './approvals';
import { OrgApiError, type OrgTransport } from './org';

export interface FrozenMedia {
  assetId: string;
  assetVersionId: string;
  versionNo: number;
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  kind: 'image' | 'video' | 'document';
}

export interface FrozenVariant {
  socialAccountId: string;
  provider: string;
  accountType: string;
  accountName: string;
  /** The resolved copy of this channel, exactly as frozen. */
  copy: string;
  media: FrozenMedia[];
}

export interface FrozenSnapshot {
  schema: 1;
  postId: string;
  brandId: string;
  revision: number;
  title: string;
  brief: string | null;
  caption: string;
  variants: FrozenVariant[];
}

export interface ContentApprovalPreview {
  /** The engine's view of the request (steps, decisions, what the caller may do); null for a view-only caller. */
  request: ApprovalRequest | null;
  requestId: string;
  requestStatus: string;
  post: {
    id: string;
    brandId: string;
    brandName: string;
    title: string;
    status: string;
    revision: number;
    /** The post moved past the version this request is about. */
    stale: boolean;
  };
  version: {
    id: string;
    versionNo: number;
    revision: number;
    contentHash: string;
    verified: boolean;
    frozenAt: string;
    frozenBy: { membershipId: string; displayName: string | null };
  };
  snapshot: FrozenSnapshot;
}

export interface ContentApprovalSummary {
  requestId: string;
  postId: string;
  title: string;
  brandId: string;
  brandName: string;
  versionNo: number;
  channels: { provider: string; accountName: string }[];
  stale: boolean;
}

export interface ContentApprovalsApi {
  preview(requestId: string): Promise<ContentApprovalPreview>;
  /** Descriptions of content requests; the ones the caller may not see are simply absent. */
  summaries(requestIds: string[]): Promise<ContentApprovalSummary[]>;
}

export function createHttpContentApprovalsApi(transport: OrgTransport): ContentApprovalsApi {
  async function call<T>(path: string): Promise<T> {
    const res = await transport.request('GET', path, undefined);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    const e = (
      res.body as
        | { error?: { code?: string; message?: string; details?: unknown; correlationId?: string } }
        | undefined
    )?.error;
    throw new OrgApiError(
      res.status,
      e?.code ?? `HTTP_${res.status}`,
      e?.message ?? 'Request failed',
      e?.details,
      e?.correlationId,
    );
  }
  return {
    preview: (requestId) => call(`/content/approvals/${encodeURIComponent(requestId)}/preview`),
    summaries: async (requestIds) => {
      if (requestIds.length === 0) return [];
      const q = new URLSearchParams({ requestIds: requestIds.slice(0, 50).join(',') });
      return (await call<{ items: ContentApprovalSummary[] }>(`/content/approvals/summaries?${q}`))
        .items;
    },
  };
}
