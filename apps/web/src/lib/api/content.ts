/**
 * API client for the Studio content screens (task 3.2 ideas, media and posts; 3.3 approval history), until a
 * generated client replaces it.
 *
 * Pure module (no `server-only`, no Next imports): it talks to the REST API through the injected transport the
 * organization client uses, so it is unit-testable. Server wiring is `content.server.ts`.
 */
import type { ApprovalRequest } from './approvals';
import type { FileItem } from './files';
import { OrgApiError, type OrgTransport } from './org';

export type IdeaStatus = 'open' | 'converted' | 'discarded';
export interface Idea {
  id: string;
  brandId: string;
  campaignId: string | null;
  title: string;
  description: string | null;
  status: IdeaStatus;
  ownerMembershipId: string;
  targetDate: string | null;
  channels: string[];
  pillar: string | null;
  postId: string | null;
  canWrite: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface IdeaInput {
  brandId: string;
  campaignId?: string | null;
  title: string;
  description?: string | null;
  targetDate?: string | null;
  channels?: string[];
  pillar?: string | null;
}
export interface IdeaPatch {
  campaignId?: string | null;
  title?: string;
  description?: string | null;
  targetDate?: string | null;
  channels?: string[];
  pillar?: string | null;
  status?: 'open' | 'discarded';
}

export type MediaKind = 'image' | 'video' | 'document';
export interface AssetVersion {
  id: string;
  versionNo: number;
  createdByMembershipId: string;
  createdAt: string;
  file: FileItem;
}
export interface Asset {
  id: string;
  brandId: string;
  name: string;
  kind: MediaKind;
  status: 'active' | 'archived';
  versionCount: number;
  latestVersion: AssetVersion | null;
  canWrite: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface AssetDetail extends Asset {
  versions: AssetVersion[];
}

export const CONTENT_STATUSES = [
  'draft',
  'in_production',
  'in_review',
  'changes_requested',
  'approved',
  'scheduled',
  'publishing',
  'published',
  'failed',
  'cancelled',
] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];

export interface MediaRef {
  assetId: string;
  assetVersionId: string;
  assetName: string;
  versionNo: number;
  kind: MediaKind;
  fileId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  fileStatus: string;
  usable: boolean;
  assetArchived: boolean;
}
export interface Variant {
  id: string;
  socialAccountId: string;
  provider: string;
  accountType: string;
  accountName: string;
  accountStatus: string;
  testMode: boolean;
  copy: string | null;
  effectiveCopy: string;
  mediaMode: 'inherit' | 'custom';
  effectiveMedia: MediaRef[];
}
export interface ValidationIssue {
  code: string;
  severity: 'error' | 'warning';
  socialAccountId?: string;
  assetId?: string;
}
export interface Post {
  id: string;
  brandId: string;
  campaignId: string | null;
  ideaId: string | null;
  title: string;
  brief: string | null;
  caption: string;
  status: ContentStatus;
  allowedNext: ContentStatus[];
  ownerMembershipId: string;
  dueAt: string | null;
  revision: number;
  currentVersionId: string | null;
  approvedVersionId: string | null;
  canWrite: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface PostSummary extends Post {
  targets: { socialAccountId: string; provider: string }[];
}
export interface PostDetail extends Post {
  media: MediaRef[];
  variants: Variant[];
  issues: ValidationIssue[];
}
export interface ContentVersion {
  id: string;
  postId: string;
  versionNo: number;
  revision: number;
  contentHash: string;
  frozenByMembershipId: string;
  createdAt: string;
  current: boolean;
}
export interface PostApproval {
  requestId: string;
  status: string;
  resourceRevision: number;
  versionId: string | null;
  versionNo: number | null;
  createdAt: string;
  closedAt: string | null;
}

export interface VariantInput {
  socialAccountId: string;
  copy?: string | null;
  media?: { assetVersionId: string }[] | null;
}
export interface PostInput {
  brandId: string;
  campaignId?: string | null;
  ideaId?: string | null;
  title: string;
  brief?: string | null;
  caption?: string;
}
export interface PostPatch {
  ownerMembershipId?: string;
  campaignId?: string | null;
  title?: string;
  brief?: string | null;
  caption?: string;
  dueAt?: string | null;
  media?: { assetVersionId: string }[];
  variants?: VariantInput[];
}

export interface BrandRef {
  id: string;
  name: string;
  status: string;
}
export interface CampaignRef {
  id: string;
  brandId: string;
  name: string;
}
export interface AccountRef {
  id: string;
  provider: string;
  accountType: string;
  displayName: string;
  handle: string | null;
  status: 'connected' | 'reauthorization_required' | 'disconnected';
  testMode: boolean;
  brandId: string | null;
  lastErrorCode: string | null;
  /** The newest publish attempt failed with `target_selection_required` (the grant covers several targets). */
  targetSelectionRequired: boolean;
}

/** One page of a list endpoint. */
export interface Paged<T> {
  items: T[];
  canWrite: boolean;
  total: number;
  page: number;
  pageSize: number;
}
export interface PageQuery {
  page?: number;
  pageSize?: number;
}

/** A frozen version with what was frozen (the snapshot is what approvers saw). */
export interface FrozenVersion extends ContentVersion {
  snapshot?: {
    title: string;
    brief: string | null;
    caption: string;
    variants: {
      socialAccountId: string;
      provider: string;
      accountName: string;
      copy: string;
      media: { assetId: string; versionNo: number; fileName: string }[];
    }[];
  };
}

/** A publishing job of a post (task 3.6): one target of one schedule. */
export interface PublishJob {
  id: string;
  socialAccountId: string;
  provider: string;
  status: string;
  revision: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  updatedAt: string;
}

export interface ProviderLimits {
  provider: string;
  accountType: string;
  maxTextLength: number | null;
  maxMedia: number;
}
export interface MemberRef {
  id: string;
  displayName: string;
}

export interface ContentApi {
  listIdeas(
    q?: { brandId?: string; status?: IdeaStatus | 'all'; q?: string } & PageQuery,
  ): Promise<Paged<Idea>>;
  createIdea(input: IdeaInput): Promise<Idea>;
  updateIdea(id: string, expectedVersion: number, patch: IdeaPatch): Promise<Idea>;
  convertIdea(id: string, title?: string): Promise<PostDetail>;
  listAssets(
    q?: {
      brandId?: string;
      kind?: MediaKind;
      status?: 'active' | 'archived' | 'all';
      q?: string;
    } & PageQuery,
  ): Promise<Paged<Asset>>;
  createAsset(input: { brandId: string; name: string; kind: MediaKind }): Promise<Asset>;
  getAsset(id: string): Promise<AssetDetail>;
  updateAsset(
    id: string,
    expectedVersion: number,
    patch: { name?: string; status?: 'active' | 'archived' },
  ): Promise<Asset>;
  listPosts(
    q?: {
      brandId?: string;
      campaignId?: string;
      status?: ContentStatus | 'all';
      q?: string;
    } & PageQuery,
  ): Promise<Paged<PostSummary>>;
  createPost(input: PostInput): Promise<PostDetail>;
  getPost(id: string): Promise<PostDetail>;
  updatePost(id: string, expectedVersion: number, patch: PostPatch): Promise<PostDetail>;
  validatePost(id: string): Promise<{ valid: boolean; issues: ValidationIssue[] }>;
  submitPost(id: string, expectedVersion?: number, note?: string): Promise<PostDetail>;
  /** Withdraws a submission (or reopens an approved post): the post goes back to production. */
  withdrawPost(id: string, expectedVersion?: number): Promise<PostDetail>;
  cancelPost(id: string, expectedVersion?: number): Promise<PostDetail>;
  listVersions(id: string): Promise<ContentVersion[]>;
  getVersion(id: string, versionId: string): Promise<FrozenVersion>;
  listPostJobs(postId: string): Promise<PublishJob[]>;
  listMembers(): Promise<MemberRef[]>;
  listProviderLimits(): Promise<ProviderLimits[]>;
  listPostApprovals(id: string): Promise<PostApproval[]>;
  getApprovalRequest(requestId: string): Promise<ApprovalRequest>;
  listBrands(): Promise<BrandRef[]>;
  listCampaigns(brandId?: string): Promise<CampaignRef[]>;
  listAccounts(brandId: string): Promise<AccountRef[]>;
}

/** Page parameters are only sent when set (the API defaults apply otherwise). */
const paging = (q: PageQuery): Record<string, string | undefined> => ({
  page: q.page ? String(q.page) : undefined,
  pageSize: q.pageSize ? String(q.pageSize) : undefined,
});

const qs = (params: Record<string, string | undefined>): string => {
  const sp = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]);
  return sp.size ? `?${sp}` : '';
};

export function createHttpContentApi(transport: OrgTransport): ContentApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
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
  const id = (v: string) => encodeURIComponent(v);
  const items = async <T>(path: string): Promise<T[]> =>
    (await call<{ items: T[] }>('GET', path)).items;
  return {
    listIdeas: (q = {}) =>
      call(
        'GET',
        `/content/ideas${qs({ brandId: q.brandId, status: q.status, q: q.q, ...paging(q) })}`,
      ),
    createIdea: (input) => call('POST', '/content/ideas', input),
    updateIdea: (iid, expectedVersion, patch) =>
      call('PATCH', `/content/ideas/${id(iid)}`, { expectedVersion, ...patch }),
    convertIdea: (iid, title) =>
      call('POST', `/content/ideas/${id(iid)}/convert`, title ? { title } : {}),
    listAssets: (q = {}) =>
      call(
        'GET',
        `/content/media${qs({ brandId: q.brandId, kind: q.kind, status: q.status, q: q.q, ...paging(q) })}`,
      ),
    createAsset: (input) => call('POST', '/content/media', input),
    getAsset: (aid) => call('GET', `/content/media/${id(aid)}`),
    updateAsset: (aid, expectedVersion, patch) =>
      call('PATCH', `/content/media/${id(aid)}`, { expectedVersion, ...patch }),
    listPosts: (q = {}) =>
      call(
        'GET',
        `/content/posts${qs({ brandId: q.brandId, campaignId: q.campaignId, status: q.status, q: q.q, ...paging(q) })}`,
      ),
    createPost: (input) => call('POST', '/content/posts', input),
    getPost: (pid) => call('GET', `/content/posts/${id(pid)}`),
    updatePost: (pid, expectedVersion, patch) =>
      call('PATCH', `/content/posts/${id(pid)}`, { expectedVersion, ...patch }),
    validatePost: (pid) => call('POST', `/content/posts/${id(pid)}/validate`, {}),
    submitPost: (pid, expectedVersion, note) =>
      call('POST', `/content/posts/${id(pid)}/submit`, {
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        ...(note ? { note } : {}),
      }),
    withdrawPost: (pid, expectedVersion) =>
      call('POST', `/content/posts/${id(pid)}/transitions`, {
        to: 'in_production',
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      }),
    cancelPost: (pid, expectedVersion) =>
      call('POST', `/content/posts/${id(pid)}/transitions`, {
        to: 'cancelled',
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      }),
    listVersions: (pid) => items(`/content/posts/${id(pid)}/versions`),
    listPostJobs: (pid) => items(`/publishing/jobs?postId=${id(pid)}&limit=50`),
    getVersion: (pid, vid) => call('GET', `/content/posts/${id(pid)}/versions/${id(vid)}`),
    // the member list needs member.read: a content creator without it just edits without the owner picker
    listMembers: async () => {
      try {
        const page = await call<{ items: { id: string; displayName: string }[] }>(
          'GET',
          '/members?status=active&limit=100',
        );
        return page.items.map((m) => ({ id: m.id, displayName: m.displayName }));
      } catch {
        return [];
      }
    },
    listProviderLimits: async () => {
      const providers = await items<{
        provider: string;
        accountTypes: {
          accountType: string;
          limits: { maxTextLength: number | null; maxMedia: number };
        }[];
      }>('/social/providers');
      return providers.flatMap((p) =>
        p.accountTypes.map((a) => ({
          provider: p.provider,
          accountType: a.accountType,
          maxTextLength: a.limits.maxTextLength,
          maxMedia: a.limits.maxMedia,
        })),
      );
    },
    listPostApprovals: (pid) => items(`/content/posts/${id(pid)}/approvals`),
    getApprovalRequest: (rid) => call('GET', `/approvals/requests/${id(rid)}`),
    listBrands: () => items('/brands?status=active'),
    listCampaigns: (brandId) => items(`/campaigns${qs({ brandId })}`),
    listAccounts: (brandId) => items(`/social/accounts${qs({ brandId })}`),
  };
}
