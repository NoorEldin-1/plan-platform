import type { OrgTransport } from './org';
import { makeCall, qs } from './rest';

export type LegalHoldScope = 'project' | 'user';
export type LegalHoldStatus = 'active' | 'released';

export interface LegalHold {
  id: string;
  scope: LegalHoldScope;
  subject: { id: string; label: string; detail: string | null };
  reason: string;
  status: LegalHoldStatus;
  placedAt: string;
  placedByMembershipId: string;
  releasedAt: string | null;
  releaseReason: string | null;
  version: number;
}

export type PlaceHoldInput =
  | { scope: 'project'; projectId: string; reason: string }
  | { scope: 'user'; userId: string; reason: string };

export interface LegalHoldsApi {
  list(status?: LegalHoldStatus | 'all'): Promise<LegalHold[]>;
  place(input: PlaceHoldInput): Promise<LegalHold>;
  release(id: string, expectedVersion: number, reason: string): Promise<LegalHold>;
}

/** `/legal-holds` of the API: holds that block deletion and retention purge. The API authorizes everything. */
export function createHttpLegalHoldsApi(transport: OrgTransport): LegalHoldsApi {
  const call = makeCall(transport);
  return {
    list: async (status = 'all') =>
      (await call<{ items: LegalHold[] }>('GET', `/legal-holds${qs({ status })}`)).items,
    place: (input) => call('POST', '/legal-holds', input),
    release: (id, expectedVersion, reason) =>
      call('POST', `/legal-holds/${encodeURIComponent(id)}/release`, { expectedVersion, reason }),
  };
}
