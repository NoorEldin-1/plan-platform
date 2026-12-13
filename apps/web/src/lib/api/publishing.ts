/**
 * API client for scheduling and the publishing queue (task 3.6 contract, `/publishing`), plus the read-only lists the
 * Studio calendar, queue, analytics and inbox need (posts, social accounts). The 3.6 API is typed locally here until a
 * generated client replaces it.
 *
 * Pure module (no `server-only`, no Next imports): it talks to the REST API through the injected transport the
 * organization client uses, so it is unit-testable. Server wiring is `publishing.server.ts`.
 */
import { OrgApiError, type OrgTransport } from './org';

export const JOB_STATUSES = [
  'scheduled',
  'running',
  'retry_wait',
  'pending_provider',
  'reconciliation_required',
  'published',
  'failed',
  'cancelled',
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** The kinds of the append-only job history (mirrors the API; the history dialog names each in the UI language). */
export const JOB_EVENT_KINDS = [
  'scheduled',
  'claimed',
  'recheck_failed',
  'published',
  'retry_scheduled',
  'pending',
  'failed',
  'reconciliation_required',
  'reconciled',
  'lookup_inconclusive',
  'stuck_recovered',
  'cancelled',
  'rescheduled',
  'retried',
  'resolved',
  'superseded',
] as const;

export interface JobActions {
  canCancel: boolean;
  canRetry: boolean;
  canResolve: boolean;
  canLookup: boolean;
}

export interface PublishingJob {
  id: string;
  scheduleId: string;
  postId: string;
  brandId: string;
  revision: number;
  versionId: string;
  socialAccountId: string;
  provider: string;
  status: JobStatus;
  runAt: string | null;
  attemptCount: number;
  reconcileCount: number;
  providerPostId: string | null;
  providerUrl: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  publishedAt: string | null;
  finishedAt: string | null;
  testMode: boolean;
  actions: JobActions;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface PublishingJobEvent {
  id: string;
  kind: string;
  attemptNo: number;
  fromStatus: string | null;
  toStatus: string | null;
  code: string | null;
  message: string | null;
  actorMembershipId: string | null;
  at: string;
}

export interface PublishingJobDetail extends PublishingJob {
  events: PublishingJobEvent[];
}

export interface PublishingSchedule {
  id: string;
  postId: string;
  brandId: string;
  revision: number;
  versionId: string;
  scheduledAt: string;
  timeZone: string;
  /** Wall time in `timeZone`, `YYYY-MM-DDTHH:mm`. */
  localTime: string;
  utcOffset: string;
  status: 'active' | 'cancelled' | 'invalidated';
  testMode: boolean;
  createdByMembershipId: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  version: number;
  actions: { canReschedule: boolean; canCancel: boolean };
  jobs: PublishingJob[];
}

export type Disambiguation = 'earlier' | 'later';

export interface ScheduleInput {
  versionId: string;
  expectedRevision: number;
  localTime: string;
  timeZone?: string;
  disambiguation?: Disambiguation;
  accountIds?: string[];
  /** Confirms publishing again to accounts that already published this post. */
  republish?: boolean;
}

export interface RescheduleInput {
  localTime: string;
  timeZone?: string;
  disambiguation?: Disambiguation;
}

export type ResolveInput =
  | { outcome: 'published'; providerPostId: string; url?: string; note?: string }
  | { outcome: 'not_published'; note?: string };

export interface JobListQuery {
  status?: JobStatus;
  postId?: string;
  attention?: boolean;
  brandId?: string;
  accountId?: string;
  limit?: number;
  offset?: number;
}

export interface ScheduleListQuery {
  brandId?: string;
  status?: PublishingSchedule['status'];
  /** UTC window on the scheduled instant (ISO with offset). */
  from?: string;
  to?: string;
  limit?: number;
}

export interface StudioPost {
  id: string;
  brandId: string;
  title: string;
  status: string;
  revision: number;
  approvedVersionId: string | null;
  targets: { socialAccountId: string; provider: string }[];
}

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

export interface StudioAccount {
  id: string;
  provider: string;
  accountType: string;
  displayName: string;
  handle: string | null;
  status: 'connected' | 'reauthorization_required' | 'disconnected';
  testMode: boolean;
  brandId: string | null;
  capabilities: { capabilities: Record<CapabilityKey, CapabilityState> } | null;
}

export interface MetricReading {
  socialAccountId: string;
  provider: string;
  providerPostId: string;
  metric: string;
  value: number;
  snapshotAt: string;
  windowStart: string | null;
  windowEnd: string | null;
}

export const ANALYTICS_GROUPS = ['content', 'platform', 'brand', 'campaign', 'account'] as const;
export type AnalyticsGroup = (typeof ANALYTICS_GROUPS)[number];

export interface AnalyticsQuery {
  groupBy?: AnalyticsGroup;
  brandId?: string;
  provider?: string;
  limit?: number;
  offset?: number;
}

export interface AnalyticsRow {
  key: string;
  /** Null for "no campaign" (empty key) or a row the viewer cannot name. */
  label: string | null;
  published: number;
  failed: number;
  metricsLinkPending: number;
  lastPublishedAt: string | null;
  metrics: Record<string, number>;
}

export interface AnalyticsResult {
  groupBy: AnalyticsGroup;
  total: number;
  items: AnalyticsRow[];
}

export interface PublishingApi {
  listSchedules(q?: ScheduleListQuery): Promise<{ items: PublishingSchedule[] }>;
  createSchedule(postId: string, input: ScheduleInput): Promise<unknown>;
  reschedule(
    scheduleId: string,
    expectedVersion: number,
    input: RescheduleInput,
  ): Promise<PublishingSchedule>;
  cancelSchedule(
    scheduleId: string,
    expectedVersion: number,
    reason?: string,
  ): Promise<PublishingSchedule>;
  listJobs(q?: JobListQuery): Promise<{ items: PublishingJob[]; total: number }>;
  getJob(id: string): Promise<PublishingJobDetail>;
  cancelJob(id: string, expectedVersion: number): Promise<PublishingJob>;
  retryJob(id: string, expectedVersion: number): Promise<PublishingJob>;
  lookupJob(id: string, expectedVersion: number): Promise<PublishingJob>;
  resolveJob(id: string, expectedVersion: number, input: ResolveInput): Promise<PublishingJob>;
  listPosts(q?: {
    brandId?: string;
    status?: string;
    ids?: readonly string[];
    /** The content list is paged (default 50, at most 100). */
    pageSize?: number;
  }): Promise<{ items: StudioPost[] }>;
  listAccounts(q?: { brandId?: string }): Promise<{ items: StudioAccount[] }>;
  listMetrics(q?: {
    accountId?: string;
    postIds?: readonly string[];
  }): Promise<{ items: MetricReading[]; hasMore: boolean }>;
  analytics(q?: AnalyticsQuery): Promise<AnalyticsResult>;
}

export const qs = (params: Record<string, string | number | boolean | undefined>): string => {
  const entries = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => [k, String(v)] as [string, string]);
  const sp = new URLSearchParams(entries);
  return sp.size ? `?${sp}` : '';
};

export function createHttpPublishingApi(transport: OrgTransport): PublishingApi {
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
    listSchedules: (q = {}) => call('GET', `/publishing/schedules${qs({ ...q })}`),
    createSchedule: (postId, input) =>
      call('POST', `/publishing/posts/${id(postId)}/schedules`, input),
    reschedule: (sid, expectedVersion, input) =>
      call('POST', `/publishing/schedules/${id(sid)}/reschedule`, { expectedVersion, ...input }),
    cancelSchedule: (sid, expectedVersion, reason) =>
      call('POST', `/publishing/schedules/${id(sid)}/cancel`, {
        expectedVersion,
        ...(reason ? { reason } : {}),
      }),
    listJobs: (q = {}) => call('GET', `/publishing/jobs${qs({ ...q })}`),
    getJob: (jid) => call('GET', `/publishing/jobs/${id(jid)}`),
    cancelJob: (jid, expectedVersion) =>
      call('POST', `/publishing/jobs/${id(jid)}/cancel`, { expectedVersion }),
    retryJob: (jid, expectedVersion) =>
      call('POST', `/publishing/jobs/${id(jid)}/retry`, { expectedVersion }),
    lookupJob: (jid, expectedVersion) =>
      call('POST', `/publishing/jobs/${id(jid)}/lookup`, { expectedVersion }),
    resolveJob: (jid, expectedVersion, input) =>
      call('POST', `/publishing/jobs/${id(jid)}/resolve`, { expectedVersion, ...input }),
    listPosts: (q = {}) =>
      call(
        'GET',
        `/content/posts${qs({ brandId: q.brandId, status: q.status, ids: q.ids?.join(','), pageSize: q.pageSize })}`,
      ),
    listMetrics: (q = {}) =>
      call(
        'GET',
        `/social/metrics${qs({ accountId: q.accountId, postIds: q.postIds?.join(',') })}`,
      ),
    analytics: (q = {}) => call('GET', `/publishing/analytics${qs({ ...q })}`),
    listAccounts: (q = {}) => call('GET', `/social/accounts${qs({ brandId: q.brandId })}`),
  };
}

const POST_IDS_PER_CALL = 100;

/** Titles of exactly the posts the screen shows, looked up by id (the post list is limited, a lookup is not). */
export async function postTitles(
  api: Pick<PublishingApi, 'listPosts'>,
  postIds: readonly string[],
): Promise<Record<string, string>> {
  const unique = [...new Set(postIds)];
  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += POST_IDS_PER_CALL) {
    chunks.push(unique.slice(i, i + POST_IDS_PER_CALL));
  }
  const pages = await Promise.all(
    chunks.map((ids) => api.listPosts({ ids, pageSize: POST_IDS_PER_CALL })),
  );
  return Object.fromEntries(pages.flatMap((p) => p.items.map((x) => [x.id, x.title] as const)));
}
