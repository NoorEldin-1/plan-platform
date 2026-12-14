/**
 * API client of the Studio community inbox (feature `studio.inbox`): the items the worker pulled from the connected
 * accounts, the last poll outcome per account, and closing / assigning an item.
 *
 * Pure module (no `server-only`, no Next imports) so it is unit-testable; server wiring is `studio-inbox.server.ts`.
 */
import type { OrgTransport } from './org';
import { createCaller, encodeQuery } from './studio';

export type InboxStatus = 'open' | 'done';
export type InboxFilter = InboxStatus | 'all';
export type InboxKind = 'comment' | 'message' | 'mention';

export interface InboxItem {
  id: string;
  socialAccountId: string;
  provider: string;
  kind: InboxKind;
  author: string;
  body: string;
  occurredAt: string;
  status: InboxStatus;
  assigneeMembershipId: string | null;
  handledAt: string | null;
  version: number;
}

export interface InboxList {
  items: InboxItem[];
  total: number;
  hasMore: boolean;
}

export interface InboxSync {
  socialAccountId: string;
  lastAttemptAt: string;
  nextPullAt: string;
  lastStatus: string;
  lastErrorCode: string | null;
  itemsStored: number;
}

export interface InboxQuery {
  status?: InboxFilter;
  accountId?: string;
  kind?: InboxKind;
  limit?: number;
  offset?: number;
}

export interface InboxUpdate {
  status?: InboxStatus;
  assigneeMembershipId?: string | null;
}

export interface StudioInboxApi {
  list(q?: InboxQuery): Promise<InboxList>;
  sync(): Promise<InboxSync[]>;
  update(id: string, expectedVersion: number, change: InboxUpdate): Promise<InboxItem>;
}

export function createHttpStudioInboxApi(transport: OrgTransport): StudioInboxApi {
  const call = createCaller(transport);
  return {
    list: (q = {}) =>
      call(
        'GET',
        `/studio/inbox${encodeQuery({
          status: q.status,
          accountId: q.accountId,
          kind: q.kind,
          limit: q.limit?.toString(),
          offset: q.offset?.toString(),
        })}`,
      ),
    sync: async () => (await call<{ items: InboxSync[] }>('GET', '/studio/inbox/sync')).items,
    update: (id, expectedVersion, change) =>
      call('PATCH', `/studio/inbox/${encodeURIComponent(id)}`, { expectedVersion, ...change }),
  };
}

/** Why an account has no conversations: the poll outcome as a translation key suffix. */
export function syncReason(s: Pick<InboxSync, 'lastStatus' | 'lastErrorCode'> | undefined): string {
  if (!s) return 'pending';
  if (s.lastStatus === 'ok') return 'ok';
  if (s.lastErrorCode === 'feature_disabled') return 'featureOff';
  if (s.lastStatus === 'skipped_capability') return 'notVerified';
  if (s.lastStatus === 'reauthorization_required') return 'reauthorize';
  if (s.lastStatus === 'rate_limited') return 'rateLimited';
  if (s.lastStatus === 'skipped_no_adapter') return 'notConfigured';
  if (s.lastStatus === 'skipped_not_connected') return 'disconnected';
  return 'failed';
}
