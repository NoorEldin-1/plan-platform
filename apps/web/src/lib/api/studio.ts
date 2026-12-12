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

export interface StudioApi {
  listBrands(q?: {
    status?: BrandStatus | 'all';
    q?: string;
  }): Promise<{ items: Brand[]; canManage: boolean }>;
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
  }): Promise<{ items: Campaign[]; canManage: boolean }>;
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

export function createHttpStudioApi(transport: OrgTransport): StudioApi {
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
  return {
    listBrands: (q = {}) => call('GET', `/brands${qs({ status: q.status, q: q.q })}`),
    createBrand: (input) => call('POST', '/brands', input),
    updateBrand: (bid, expectedVersion, input) =>
      call('PATCH', `/brands/${id(bid)}`, { expectedVersion, ...input }),
    listCampaigns: (q = {}) =>
      call('GET', `/campaigns${qs({ brandId: q.brandId, status: q.status, q: q.q })}`),
    createCampaign: (input) => call('POST', '/campaigns', input),
    updateCampaign: (cid, expectedVersion, input) =>
      call('PATCH', `/campaigns/${id(cid)}`, { expectedVersion, ...input }),
  };
}
