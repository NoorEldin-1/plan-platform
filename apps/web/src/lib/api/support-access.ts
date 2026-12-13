import type { OrgTransport } from './org';
import { makeCall } from './rest';

export type SupportAccessStatus = 'requested' | 'active' | 'denied' | 'revoked' | 'expired';

export interface SupportGrant {
  id: string;
  status: SupportAccessStatus;
  reason: string;
  requestedBy: { userId: string; email: string | null; displayName: string | null };
  requestedScope: string[];
  requestedHours: number;
  scope: string[];
  decidedByUserId: string | null;
  decidedAt: string | null;
  expiresAt: string | null;
  endedAt: string | null;
  createdAt: string;
  version: number;
}

export interface SupportGrantList {
  grants: SupportGrant[];
  maxHours: number;
  scopable: string[];
}

export interface ActiveSupportAccess {
  active: { id: string; expiresAt: string; scope: string[] }[];
}

export interface SupportAccessApi {
  list(): Promise<SupportGrantList>;
  active(): Promise<ActiveSupportAccess>;
  approve(id: string, body?: { hours?: number; scope?: string[] }): Promise<SupportGrant>;
  deny(id: string): Promise<SupportGrant>;
  revoke(id: string): Promise<SupportGrant>;
}

/** `/support-access/*` of the API (task 4.8a). The API authorizes everything. */
export function createHttpSupportAccessApi(transport: OrgTransport): SupportAccessApi {
  const call = makeCall(transport);
  const id = (value: string): string => encodeURIComponent(value);
  return {
    list: () => call<SupportGrantList>('GET', '/support-access/grants'),
    active: () => call<ActiveSupportAccess>('GET', '/support-access/active'),
    approve: (grant, body = {}) =>
      call<SupportGrant>('POST', `/support-access/grants/${id(grant)}/approve`, body),
    deny: (grant) => call<SupportGrant>('POST', `/support-access/grants/${id(grant)}/deny`, {}),
    revoke: (grant) => call<SupportGrant>('POST', `/support-access/grants/${id(grant)}/revoke`, {}),
  };
}

/** Where a privileged action sends the person when the API answers 403 MFA_REQUIRED. */
export function mfaRequiredHref(returnTo: string): string {
  const safe = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/dashboard';
  return `/mfa-required?returnTo=${encodeURIComponent(safe)}`;
}
