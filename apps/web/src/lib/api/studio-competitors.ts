/**
 * API client of Studio competitor tracking: public accounts a brand follows, read by the worker through official
 * provider APIs, and the matrix of providers that can (or cannot) be followed.
 *
 * Pure module (no `server-only`, no Next imports) so it is unit-testable; server wiring is `studio-competitors.server.ts`.
 */
import type { OrgTransport } from './org';
import { createCaller, encodeQuery } from './studio';

export type CompetitorReason =
  'no_public_api' | 'requires_platform_review' | 'business_accounts_only';

export interface CompetitorSnapshot {
  collectedAt: string;
  followers: number | null;
  mediaCount: number | null;
  avgLikes: number | null;
  avgComments: number | null;
  sampledPosts: number;
}

export interface Competitor {
  id: string;
  brandId: string;
  provider: string;
  handle: string;
  displayName: string;
  status: 'active' | 'archived';
  lastCheckedAt: string | null;
  nextCheckAt: string;
  lastStatus: string;
  lastErrorCode: string | null;
  latest: CompetitorSnapshot | null;
  previous: CompetitorSnapshot | null;
  version: number;
}

export interface CompetitorDetail extends Competitor {
  history: CompetitorSnapshot[];
}

export interface CompetitorProvider {
  provider: string;
  trackable: boolean;
  reason: string | null;
  accountTypes: { accountType: string; state: string; reason: string | null }[];
}

export interface CompetitorInput {
  brandId: string;
  provider: string;
  handle: string;
}

export interface StudioCompetitorsApi {
  list(q?: { brandId?: string; status?: 'active' | 'archived' }): Promise<Competitor[]>;
  get(id: string): Promise<CompetitorDetail>;
  providers(): Promise<CompetitorProvider[]>;
  create(input: CompetitorInput): Promise<Competitor>;
  archive(id: string, expectedVersion: number): Promise<Competitor>;
}

export function createHttpStudioCompetitorsApi(transport: OrgTransport): StudioCompetitorsApi {
  const call = createCaller(transport);
  return {
    list: async (q = {}) =>
      (
        await call<{ items: Competitor[] }>(
          'GET',
          `/studio/competitors${encodeQuery({ brandId: q.brandId, status: q.status })}`,
        )
      ).items,
    get: (id) => call('GET', `/studio/competitors/${encodeURIComponent(id)}`),
    providers: async () =>
      (await call<{ items: CompetitorProvider[] }>('GET', '/studio/competitors/providers')).items,
    create: (input) => call('POST', '/studio/competitors', input),
    archive: (id, expectedVersion) =>
      call('POST', `/studio/competitors/${encodeURIComponent(id)}/archive`, { expectedVersion }),
  };
}

/** Change of followers between the last two readings; null when it cannot be told. */
export function followerChange(c: Pick<Competitor, 'latest' | 'previous'>): number | null {
  const a = c.latest?.followers;
  const b = c.previous?.followers;
  return typeof a === 'number' && typeof b === 'number' ? a - b : null;
}

/** Translation key suffix for the outcome of the last check. */
export function checkReason(c: Pick<Competitor, 'lastStatus'>): string {
  switch (c.lastStatus) {
    case 'ok':
    case 'pending':
    case 'rate_limited':
    case 'transient':
    case 'not_found':
    case 'no_account':
    case 'reauthorization_required':
      return c.lastStatus;
    case 'skipped_capability':
      return 'notVerified';
    case 'skipped_no_adapter':
      return 'notConfigured';
    default:
      return 'failed';
  }
}
