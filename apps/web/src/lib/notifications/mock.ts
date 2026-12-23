/**
 * DEV TOOLS ONLY (see lib/dev-tools.ts): an in-memory {@link NotificationsApi} so the notification center can be
 * built and E2E-tested on the mock session (no API). `api.server.ts` only loads it for the mock session.
 */
import { OrgApiError } from '../api/org';
import type { NotificationsApi } from './api';
import { countUnread, type NotificationItem, type PreferenceItem } from './model';

const REQUIRED = new Set(['critical', 'security']);
const DEFAULTS: Record<string, { in_app: boolean; email: boolean }> = {
  approval: { in_app: true, email: true },
  mention: { in_app: true, email: true },
  task: { in_app: true, email: false },
  deadline: { in_app: true, email: true },
  publish: { in_app: true, email: true },
  critical: { in_app: true, email: true },
  security: { in_app: true, email: true },
  system: { in_app: true, email: true },
};

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const at = (minutesAgo: number): string => new Date(Date.now() - minutesAgo * MIN).toISOString();

// Day grouping (model.ts dayGroup) uses UTC calendar days, so seeds are anchored to the current UTC day
// instead of a plain "N minutes ago", which would cross midnight and flip the heading.
const startOfDay = (): number => Math.floor(Date.now() / DAY) * DAY;

/** `minutesAgo` today, shrunk proportionally (order kept) so it never crosses the UTC midnight. */
const todayAt = (minutesAgo: number): number => {
  const elapsed = Date.now() - startOfDay();
  const spread = 90 * MIN;
  const ago = Math.min(minutesAgo * MIN, Math.floor((elapsed * minutesAgo * MIN) / spread));
  return Date.now() - ago;
};

/** A fixed hour of yesterday (UTC), whatever time it is now. */
const yesterdayAt = (hour: number): number => startOfDay() - DAY + hour * 60 * MIN;

export const seedItems = (): NotificationItem[] => [
  mk(
    '1',
    'deadline.due_today',
    'deadline',
    'WEB-107 is due today',
    'المهمة WEB-107 موعدها اليوم',
    '/tasks/t107',
    todayAt(30),
    false,
  ),
  mk(
    '2',
    'comment.created',
    'mention',
    'Layla commented on "Barista tips reel"',
    'علّقت ليلى على "ريلز نصائح الباريستا"',
    '/studio/content/c2',
    todayAt(90),
    false,
  ),
  mk(
    '3',
    'security.new_sign_in',
    'security',
    'New sign-in from Chrome on Windows (Cairo)',
    'تسجيل دخول جديد من Chrome على Windows (القاهرة)',
    '/account/security',
    yesterdayAt(12),
    true,
  ),
  mk(
    '4',
    'invitation.accepted',
    'system',
    'Ahmed accepted your invitation',
    'قبل أحمد دعوتك',
    '/organization/members',
    yesterdayAt(10),
    true,
  ),
  mk(
    '5',
    'system.weekly_report',
    'system',
    'Your weekly report is ready',
    'تقريرك الأسبوعي جاهز',
    '/reports',
    Date.now() - 5 * DAY,
    true,
  ),
];

function mk(
  id: string,
  eventType: string,
  category: string,
  en: string,
  ar: string,
  link: string,
  createdMs: number,
  read: boolean,
): NotificationItem {
  return {
    id: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    eventType,
    category,
    title: { en, ar },
    body: null,
    link,
    resourceType: null,
    resourceId: null,
    data: {},
    createdAt: new Date(createdMs).toISOString(),
    readAt: read ? new Date(createdMs + MIN).toISOString() : null,
  };
}

interface Store {
  items: NotificationItem[];
  prefs: Map<string, boolean>;
}
const stores = new Map<string, Store>();

export function createMockNotificationsApi(
  orgId: string,
  permissions: readonly string[],
): NotificationsApi {
  const store = stores.get(orgId) ?? { items: seedItems(), prefs: new Map() };
  stores.set(orgId, store);
  const sorted = () => [...store.items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const find = (id: string): NotificationItem => {
    const n = store.items.find((x) => x.id === id);
    if (!n) throw new OrgApiError(404, 'NOT_FOUND', 'Notification not found');
    return n;
  };
  const prefList = (): PreferenceItem[] =>
    Object.entries(DEFAULTS).map(([category, def]) => ({
      category,
      required: REQUIRED.has(category),
      channels: {
        in_app: {
          enabled: REQUIRED.has(category) || (store.prefs.get(`${category}.in_app`) ?? def.in_app),
          default: def.in_app,
        },
        email: {
          enabled: REQUIRED.has(category) || (store.prefs.get(`${category}.email`) ?? def.email),
          default: def.email,
        },
      },
    }));

  return {
    async list(q = {}) {
      const status = q.status ?? 'all';
      let rows = sorted();
      if (status === 'unread') rows = rows.filter((n) => n.readAt === null);
      if (status === 'read') rows = rows.filter((n) => n.readAt !== null);
      return {
        items: rows.slice(0, q.limit ?? 30),
        nextCursor: null,
        unreadCount: countUnread(store.items),
      };
    },
    async unreadCount() {
      return countUnread(store.items);
    },
    async markRead(id) {
      const n = find(id);
      n.readAt = new Date().toISOString();
      return { ...n, unreadCount: countUnread(store.items) };
    },
    async markUnread(id) {
      const n = find(id);
      n.readAt = null;
      return { ...n, unreadCount: countUnread(store.items) };
    },
    async markAllRead() {
      let updated = 0;
      for (const n of store.items) {
        if (n.readAt !== null) continue;
        n.readAt = new Date().toISOString();
        updated += 1;
      }
      return { updated, unreadCount: 0 };
    },
    async preferences() {
      return prefList();
    },
    async setPreference({ category, channel, enabled }) {
      if (!(category in DEFAULTS))
        throw new OrgApiError(422, 'VALIDATION_FAILED', 'Unknown category');
      if (REQUIRED.has(category) && !enabled)
        throw new OrgApiError(422, 'NOTIFICATION_CATEGORY_REQUIRED', 'This category is required');
      store.prefs.set(`${category}.${channel}`, enabled);
      return prefList();
    },
    async pushSetup() {
      return { publicKey: null, devices: 0 };
    },
    async savePush() {
      return { devices: 0 };
    },
    async removePush() {
      return { devices: 0 };
    },
    async deliveries() {
      if (!permissions.includes('*') && !permissions.includes('org.manage'))
        throw new OrgApiError(403, 'FORBIDDEN', 'Access denied');
      return {
        items: [
          {
            id: '00000000-0000-4000-8000-0000000000d1',
            recipientUserId: '00000000-0000-4000-8000-0000000000e1',
            recipientEmail: 'omar@example.com',
            notificationId: null,
            eventType: 'approval.requested',
            channel: 'email',
            status: 'failed',
            attempts: 3,
            lastError: 'Connection timeout',
            lastAttemptAt: at(45),
            sentAt: null,
            createdAt: at(50),
          },
        ],
        nextCursor: null,
      };
    },
  };
}
