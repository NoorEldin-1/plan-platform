/**
 * API client for Studio brands and campaigns (task 3.1), until a generated client replaces it.
 *
 * Pure module (no `server-only`, no Next imports): it talks to the REST API through the injected transport the
 * organization client uses, so it is unit-testable. Server wiring is `studio.server.ts`.
 */
import { OrgApiError, type OrgTransport } from './org';

export type BrandStatus = 'active' | 'archived';
export type CampaignStatus = 'draft' | 'planned' | 'active' | 'paused' | 'completed' | 'cancelled';

export const CAMPAIGN_STATUSES: readonly CampaignStatus[] = [
  'draft',
  'planned',
  'active',
  'paused',
  'completed',
  'cancelled',
];
export const CAMPAIGN_CHANNELS = [
  'facebook',
  'instagram',
  'linkedin',
  'tiktok',
  'x',
  'youtube',
  'threads',
  'pinterest',
  'google_business',
] as const;
export type CampaignChannel = (typeof CAMPAIGN_CHANNELS)[number];

export interface Brand {
  id: string;
  name: string;
  description: string | null;
  timezone: string;
  status: BrandStatus;
  memberCount: number;
  accountCount: number;
  canManage: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface BrandInput {
  name: string;
  description?: string | null;
  timezone: string;
}

export interface BrandMember {
  membershipId: string;
  displayName: string;
  addedAt: string;
}

export interface BrandAccount {
  socialAccountId: string;
  provider: string;
  displayName: string;
  status: string;
}

export interface BrandDetail extends Brand {
  members: BrandMember[];
  accounts: BrandAccount[];
}

export interface CampaignKpi {
  name: string;
  target?: number | null;
  unit?: string | null;
}

export interface Campaign {
  id: string;
  brandId: string;
  brandName: string;
  name: string;
  objective: string | null;
  status: CampaignStatus;
  startDate: string;
  endDate: string;
  owner: { membershipId: string; displayName: string };
  budget: string | null;
  currency: string | null;
  channels: string[];
  kpis: CampaignKpi[];
  canManage: boolean;
  version: number;
}

export interface CampaignInput {
  brandId: string;
  name: string;
  objective?: string | null;
  status?: CampaignStatus;
  startDate: string;
  endDate: string;
  /** Exact decimal string such as "1250.50" (never a JS number). */
  budget?: string | null;
  currency?: string | null;
  channels?: CampaignChannel[];
  kpis?: CampaignKpi[];
}

/** What the dashboard needs of a post. */
export interface PostLite {
  id: string;
  title: string;
  status: string;
  dueAt: string | null;
  brandId: string;
}

/** A publishing job (task 3.6) as the dashboard needs it. */
export interface JobLite {
  id: string;
  postId: string;
  socialAccountId: string;
  provider: string;
  status: string;
  runAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  testMode: boolean;
}

/** The exact codes the publishing runner writes when the connection itself is the cause. */
export const RECONNECT_ERROR_CODES: ReadonlySet<string> = new Set([
  'revoked',
  'reauthorization_required',
]);

/** Failed jobs whose cause is the connection itself: the fix is to reconnect the account. */
export const needsReconnect = (job: Pick<JobLite, 'lastErrorCode'>): boolean =>
  RECONNECT_ERROR_CODES.has(job.lastErrorCode ?? '');

/** The posts list is capped server-side: at this length the dashboard shows "N+". */
export const POST_LIST_CAP = 200;

/** "12" or, when the list hit its cap or has more pages, "200+". */
export function countLabel(n: number, more: boolean): string {
  return more ? `${n}+` : String(n);
}

export interface StudioApi {
  listBrands(q?: {
    status?: BrandStatus | 'all';
    q?: string;
    limit?: number;
    cursor?: string;
  }): Promise<{ items: Brand[]; canManage: boolean; nextCursor: string | null }>;
  getBrand(id: string): Promise<BrandDetail>;
  addBrandMember(id: string, membershipId: string): Promise<BrandDetail>;
  removeBrandMember(id: string, membershipId: string): Promise<void>;
  assignBrandAccount(id: string, socialAccountId: string): Promise<BrandDetail>;
  unassignBrandAccount(id: string, socialAccountId: string): Promise<void>;
  getCampaign(id: string): Promise<Campaign>;
  /** Posts for the dashboard pipeline (the API caps the list at {@link POST_LIST_CAP}). */
  listPosts(): Promise<PostLite[]>;
  /** Publishing jobs: `attention` is failed + reconciliation_required. */
  listJobs(q?: {
    status?: string;
    attention?: boolean;
    /** `run_at` lists the soonest run time first (with `runFrom`, the upcoming list). */
    order?: 'updated' | 'run_at';
    runFrom?: string;
    limit?: number;
  }): Promise<{ items: JobLite[]; total: number }>;
  createBrand(input: BrandInput): Promise<Brand>;
  updateBrand(
    id: string,
    expectedVersion: number,
    input: Partial<BrandInput> & { status?: BrandStatus },
  ): Promise<Brand>;
  listCampaigns(q?: {
    brandId?: string;
    status?: CampaignStatus | 'all';
    q?: string;
    limit?: number;
    cursor?: string;
  }): Promise<{ items: Campaign[]; canManage: boolean; nextCursor: string | null }>;
  createCampaign(input: CampaignInput): Promise<Campaign>;
  updateCampaign(
    id: string,
    expectedVersion: number,
    input: Partial<CampaignInput>,
  ): Promise<Campaign>;
}

const qs = (params: Record<string, string | undefined>): string => {
  const sp = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]);
  return sp.size ? `?${sp}` : '';
};

/** One REST call through the transport; every non-2xx answer becomes an `OrgApiError` with the API's stable code. */
export function createCaller(transport: OrgTransport) {
  return async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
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
  };
}

export const encodeQuery = qs;

export function createHttpStudioApi(transport: OrgTransport): StudioApi {
  const call = createCaller(transport);
  const id = (v: string) => encodeURIComponent(v);
  return {
    listBrands: (q = {}) =>
      call(
        'GET',
        `/brands${qs({ status: q.status, q: q.q, limit: q.limit?.toString(), cursor: q.cursor })}`,
      ),
    getBrand: (bid) => call('GET', `/brands/${id(bid)}`),
    addBrandMember: (bid, membershipId) =>
      call('POST', `/brands/${id(bid)}/members`, { membershipId }),
    removeBrandMember: (bid, membershipId) =>
      call('DELETE', `/brands/${id(bid)}/members/${id(membershipId)}`),
    assignBrandAccount: (bid, socialAccountId) =>
      call('POST', `/brands/${id(bid)}/accounts`, { socialAccountId }),
    unassignBrandAccount: (bid, socialAccountId) =>
      call('DELETE', `/brands/${id(bid)}/accounts/${id(socialAccountId)}`),
    getCampaign: (cid) => call('GET', `/campaigns/${id(cid)}`),
    listJobs: (q = {}) =>
      call(
        'GET',
        `/publishing/jobs${qs({ status: q.status, attention: q.attention ? 'true' : undefined, order: q.order, runFrom: q.runFrom, limit: q.limit?.toString() })}`,
      ),
    listPosts: async () => (await call<{ items: PostLite[] }>('GET', '/content/posts')).items,
    createBrand: (input) => call('POST', '/brands', input),
    updateBrand: (bid, expectedVersion, input) =>
      call('PATCH', `/brands/${id(bid)}`, { expectedVersion, ...input }),
    listCampaigns: (q = {}) =>
      call(
        'GET',
        `/campaigns${qs({ brandId: q.brandId, status: q.status, q: q.q, limit: q.limit?.toString(), cursor: q.cursor })}`,
      ),
    createCampaign: (input) => call('POST', '/campaigns', input),
    updateCampaign: (cid, expectedVersion, input) =>
      call('PATCH', `/campaigns/${id(cid)}`, { expectedVersion, ...input }),
  };
}
