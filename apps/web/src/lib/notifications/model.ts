import type { IconName } from '@plan/ui';

/** Shapes of the notifications API (apps/api/src/modules/notifications), until a generated client replaces them. */
export interface LocalizedText {
  en: string;
  ar?: string;
}

export interface NotificationItem {
  id: string;
  eventType: string;
  category: string;
  title: LocalizedText;
  body: LocalizedText | null;
  link: string | null;
  resourceType: string | null;
  resourceId: string | null;
  data: unknown;
  createdAt: string;
  readAt: string | null;
}

export interface NotificationPage {
  items: NotificationItem[];
  nextCursor: string | null;
  unreadCount: number;
}

export type Channel = 'in_app' | 'email';

export interface PreferenceItem {
  category: string;
  required: boolean;
  channels: Record<Channel, { enabled: boolean; default: boolean }>;
}

export interface PushDevices {
  devices: number;
}
export interface PushSetup extends PushDevices {
  /** null: this installation has no web push. */
  publicKey: string | null;
}

export interface DeliveryItem {
  id: string;
  recipientUserId: string;
  recipientEmail: string;
  notificationId: string | null;
  eventType: string;
  channel: string;
  status: string;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: string | null;
  sentAt: string | null;
  createdAt: string;
}

export interface DeliveryPage {
  items: DeliveryItem[];
  nextCursor: string | null;
}

export type NotificationTab = 'all' | 'unread' | 'read';

export type Tone = 'blue' | 'violet' | 'teal' | 'amber' | 'red' | 'green' | 'gray';

/** Icon and colour per category (reference `NTYPE`). Unknown categories look like system notifications. */
export const CATEGORY_META: Record<string, { icon: IconName; tone: Tone }> = {
  approval: { icon: 'approve', tone: 'violet' },
  mention: { icon: 'message', tone: 'blue' },
  chat: { icon: 'message', tone: 'teal' },
  task: { icon: 'checkSquare', tone: 'amber' },
  deadline: { icon: 'clock', tone: 'amber' },
  publish: { icon: 'send', tone: 'teal' },
  critical: { icon: 'alert', tone: 'red' },
  security: { icon: 'shield', tone: 'red' },
  system: { icon: 'info', tone: 'gray' },
};

export const metaOf = (category: string): { icon: IconName; tone: Tone } =>
  CATEGORY_META[category] ?? CATEGORY_META.system!;

/** Text in the viewer's language; Arabic falls back to English when the producer gave no translation. */
export const textOf = (text: LocalizedText | null | undefined, locale: string): string =>
  !text ? '' : locale === 'ar' && text.ar ? text.ar : text.en;

export type DayGroup = 'today' | 'yesterday' | 'earlier';

const DAY_MS = 86_400_000;
const startOfUtcDay = (d: Date): number =>
  Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

/** Which heading a notification sits under (UTC days, like the rest of the web formatting). */
export function dayGroup(createdAt: string, now: Date): DayGroup {
  const diff = startOfUtcDay(now) - startOfUtcDay(new Date(createdAt));
  if (diff <= 0) return 'today'; // also future-dated (clock skew)
  return diff <= DAY_MS ? 'yesterday' : 'earlier';
}

/** Items in their given (newest first) order, split under day headings. Empty groups are omitted. */
export function groupByDay(
  items: readonly NotificationItem[],
  now: Date,
): { group: DayGroup; items: NotificationItem[] }[] {
  const out: { group: DayGroup; items: NotificationItem[] }[] = [];
  for (const item of items) {
    const group = dayGroup(item.createdAt, now);
    const last = out[out.length - 1];
    if (last?.group === group) last.items.push(item);
    else out.push({ group, items: [item] });
  }
  return out;
}

export const filterByTab = (
  items: readonly NotificationItem[],
  tab: NotificationTab,
): NotificationItem[] =>
  tab === 'all'
    ? [...items]
    : items.filter((n) => (tab === 'unread' ? n.readAt === null : n.readAt !== null));

export const countUnread = (items: readonly NotificationItem[]): number =>
  items.filter((n) => n.readAt === null).length;

/** Newest first, no duplicates (a realtime push can race a refetch). */
export function mergeNewest(
  existing: readonly NotificationItem[],
  incoming: NotificationItem,
): NotificationItem[] {
  if (existing.some((n) => n.id === incoming.id)) return [...existing];
  return [incoming, ...existing].sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  );
}

/** Only app-relative links are ever followed (the API stores nothing else; this is defence in depth). */
export const safeLink = (link: string | null): string | null =>
  link && /^\/(?![/\\])/.test(link) ? link : null;

/** "9" / "99+" for the bell badge. */
export const badgeText = (count: number): string => (count > 99 ? '99+' : String(count));
