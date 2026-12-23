import { OrgApiError, type OrgTransport } from '../api/org';
import type {
  DeliveryPage,
  NotificationItem,
  NotificationPage,
  NotificationTab,
  PreferenceItem,
  PushDevices,
  PushSetup,
  Channel,
} from './model';

export type MarkedItem = NotificationItem & { unreadCount: number };

/** The notifications API as the web app uses it. Server code gets the HTTP one or (dev tools) the mock. */
export interface NotificationsApi {
  list(query?: {
    status?: NotificationTab;
    limit?: number;
    cursor?: string;
  }): Promise<NotificationPage>;
  unreadCount(): Promise<number>;
  markRead(id: string): Promise<MarkedItem>;
  markUnread(id: string): Promise<MarkedItem>;
  markAllRead(): Promise<{ updated: number; unreadCount: number }>;
  preferences(): Promise<PreferenceItem[]>;
  setPreference(input: {
    category: string;
    channel: Channel;
    enabled: boolean;
  }): Promise<PreferenceItem[]>;
  /** Notifications of the browser itself. */
  pushSetup(): Promise<PushSetup>;
  savePush(input: { endpoint: string; p256dh: string; auth: string }): Promise<PushDevices>;
  removePush(endpoint: string): Promise<PushDevices>;
  /** Organization administrators only (403 for everybody else). */
  deliveries(query?: {
    status?: 'failed' | 'pending' | 'sent';
    limit?: number;
  }): Promise<DeliveryPage>;
}

function toError(status: number, body: unknown): OrgApiError {
  const e = (
    body as
      | { error?: { code?: string; message?: string; details?: unknown; correlationId?: string } }
      | undefined
  )?.error;
  return new OrgApiError(
    status,
    e?.code ?? 'UNKNOWN',
    e?.message ?? `The API answered HTTP ${status}`,
    e?.details,
    e?.correlationId,
  );
}

const qs = (query: Record<string, string | number | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export function createHttpNotificationsApi(transport: OrgTransport): NotificationsApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await transport.request(method, path, body);
    if (res.status >= 200 && res.status < 300) return res.body as T;
    throw toError(res.status, res.body);
  }
  const id = (v: string) => encodeURIComponent(v);
  return {
    list: (q = {}) =>
      call('GET', `/notifications${qs({ status: q.status, limit: q.limit, cursor: q.cursor })}`),
    unreadCount: async () =>
      (await call<{ unreadCount: number }>('GET', '/notifications/unread-count')).unreadCount,
    markRead: (nid) => call('POST', `/notifications/${id(nid)}/read`),
    markUnread: (nid) => call('POST', `/notifications/${id(nid)}/unread`),
    markAllRead: () => call('POST', '/notifications/read-all'),
    preferences: () => call('GET', '/notifications/preferences'),
    setPreference: (input) => call('PUT', '/notifications/preferences', input),
    pushSetup: () => call('GET', '/notifications/push'),
    savePush: (input) => call('POST', '/notifications/push/subscriptions', input),
    removePush: (endpoint) =>
      call('POST', '/notifications/push/subscriptions/remove', { endpoint }),
    deliveries: (q = {}) =>
      call('GET', `/notifications/deliveries${qs({ status: q.status, limit: q.limit })}`),
  };
}
