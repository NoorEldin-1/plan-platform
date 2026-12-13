/**
 * API client for Studio social accounts (tasks 3.4/3.5): providers with their capability matrix, connected
 * accounts, the OAuth connect/callback handshake, reauthorize and disconnect.
 *
 * Pure module (no `server-only`, no Next imports) so it is unit-testable; server wiring is `studio.server.ts`.
 */
import type { OrgTransport } from './org';
import { createCaller, encodeQuery } from './studio';

export type CapabilityState = 'verified' | 'not_verified' | 'unsupported';
export const CAPABILITY_KEYS = [
  'connect',
  'publish',
  'media',
  'analytics',
  'messages',
  'comments',
] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

export interface AccountTypeCapabilities {
  accountType: string;
  capabilities: Record<CapabilityKey, CapabilityState>;
  allowedMedia: ('image' | 'video' | 'text')[];
  limits: { maxTextLength: number | null; maxMedia: number; verified: boolean };
}

export type AccountStatus = 'connected' | 'reauthorization_required' | 'disconnected';

export interface SocialAccount {
  id: string;
  provider: string;
  accountType: string;
  displayName: string;
  handle: string | null;
  status: AccountStatus;
  needsReauthorization: boolean;
  scopes: string[];
  /** True for the in-repo test double: results are simulated. */
  testMode: boolean;
  brandId: string | null;
  capabilities: AccountTypeCapabilities | null;
  connectedAt: string;
  disconnectedAt: string | null;
  lastErrorCode: string | null;
  version: number;
}

export interface ProviderInfo {
  provider: string;
  testMode: boolean;
  /** An adapter is configured in this deployment (otherwise connecting is refused). */
  available: boolean;
  accountTypes: AccountTypeCapabilities[];
}

export interface OauthStart {
  authorizationUrl: string;
  transactionId: string;
  expiresAt: string;
}

export interface StudioSocialApi {
  listProviders(): Promise<ProviderInfo[]>;
  listAccounts(q?: {
    provider?: string;
    status?: AccountStatus;
    brandId?: string;
  }): Promise<SocialAccount[]>;
  connect(input: { provider: string; brandId?: string | null }): Promise<OauthStart>;
  /** Step 2: exchanges what the provider redirected back with (never both `code` and `error`). */
  callback(input: { state: string; code?: string; error?: string }): Promise<SocialAccount>;
  reauthorize(id: string): Promise<OauthStart>;
  /** Refreshes the credentials now: a grant the provider no longer honours turns the account into `reauthorization_required`. */
  check(id: string): Promise<SocialAccount>;
  disconnect(id: string, expectedVersion?: number): Promise<SocialAccount>;
  setBrand(id: string, expectedVersion: number, brandId: string | null): Promise<SocialAccount>;
}

export function createHttpStudioSocialApi(transport: OrgTransport): StudioSocialApi {
  const call = createCaller(transport);
  const id = (v: string) => encodeURIComponent(v);
  return {
    listProviders: async () =>
      (await call<{ items: ProviderInfo[] }>('GET', '/social/providers')).items,
    listAccounts: async (q = {}) =>
      (
        await call<{ items: SocialAccount[] }>(
          'GET',
          `/social/accounts${encodeQuery({ provider: q.provider, status: q.status, brandId: q.brandId })}`,
        )
      ).items,
    connect: (input) => call('POST', '/social/accounts/connect', input),
    callback: (input) => call('POST', '/social/accounts/callback', input),
    reauthorize: (aid) => call('POST', `/social/accounts/${id(aid)}/reauthorize`, {}),
    check: (aid) => call('POST', `/social/accounts/${id(aid)}/check`, {}),
    disconnect: (aid, expectedVersion) =>
      call(
        'POST',
        `/social/accounts/${id(aid)}/disconnect`,
        expectedVersion === undefined ? {} : { expectedVersion },
      ),
    setBrand: (aid, expectedVersion, brandId) =>
      call('PATCH', `/social/accounts/${id(aid)}`, { expectedVersion, brandId }),
  };
}

/** Whether a capability can be relied upon: only `verified` is; `not_verified` is shown as a readiness warning. */
export function capabilityTone(state: CapabilityState): 'green' | 'amber' | 'gray' {
  return state === 'verified' ? 'green' : state === 'not_verified' ? 'amber' : 'gray';
}

/** An account that still needs attention before it can be used for publishing. */
export function accountNeedsAttention(a: Pick<SocialAccount, 'status'>): boolean {
  return a.status !== 'connected';
}

/**
 * Where the browser may be sent to authorize: https, or plain http only for a loopback host (the test provider in
 * development). Anything else (`javascript:`, `data:`, an unexpected scheme) is refused.
 */
export function safeAuthorizationUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol === 'https:') return u.toString();
    if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
      return u.toString();
    return null;
  } catch {
    return null;
  }
}

/** `business_page` -> `Business page`: a readable fallback for an enum value without a translation. */
export function humanize(value: string): string {
  const s = value.replace(/[_-]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}
