import {
  isPushAuth,
  isPushEndpoint,
  isPushPublicKey,
  NOTIFICATION_CATEGORY_KEYS,
  NOTIFICATION_CHANNELS,
} from '@plan/notifications';
import { z } from 'zod';

export const NOTIFICATIONS_MAX_LIMIT = 100;
export const NOTIFICATIONS_DEFAULT_LIMIT = 30;

const text = (max: number) => z.string().trim().min(1).max(max);

/** `GET /notifications`. Strict: a misspelled filter must not silently return everything. */
export const listNotificationsQuery = z.strictObject({
  status: z.enum(['all', 'unread', 'read']).default('all'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(NOTIFICATIONS_MAX_LIMIT)
    .default(NOTIFICATIONS_DEFAULT_LIMIT),
  cursor: text(512).optional(),
});
export type ListNotificationsQuery = z.output<typeof listNotificationsQuery>;

/** `PUT /notifications/preferences` (one toggle). */
export const setPreferenceBody = z.strictObject({
  category: z.enum(NOTIFICATION_CATEGORY_KEYS as [string, ...string[]]),
  channel: z.enum(NOTIFICATION_CHANNELS),
  enabled: z.boolean(),
});
export type SetPreferenceBody = z.output<typeof setPreferenceBody>;

/** `GET /notifications/deliveries` (administrators). */
export const listDeliveriesQuery = z.strictObject({
  status: z.enum(['failed', 'pending', 'sent']).default('failed'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(NOTIFICATIONS_MAX_LIMIT)
    .default(NOTIFICATIONS_DEFAULT_LIMIT),
  cursor: text(512).optional(),
});
export type ListDeliveriesQuery = z.output<typeof listDeliveriesQuery>;

/** `POST /notifications/push/subscriptions`: what the browser's push manager returned. */
export const savePushSubscriptionBody = z.strictObject({
  endpoint: text(1000).refine(isPushEndpoint, 'Not the address of a known push service'),
  p256dh: text(100).refine(isPushPublicKey, 'Not a push key'),
  auth: text(40).refine(isPushAuth, 'Not a push secret'),
});
export type SavePushSubscriptionBody = z.output<typeof savePushSubscriptionBody>;

/** `POST /notifications/push/subscriptions/remove`: one browser, or all of the caller's without `endpoint`. */
export const removePushSubscriptionBody = z.strictObject({ endpoint: text(1000).optional() });
export type RemovePushSubscriptionBody = z.output<typeof removePushSubscriptionBody>;

export interface PushDevices {
  /** Browsers of the caller that get notifications. */
  devices: number;
}
export interface PushSetup extends PushDevices {
  /** Key to subscribe with; null when this installation has no web push. */
  publicKey: string | null;
}

export interface NotificationItem {
  id: string;
  eventType: string;
  category: string;
  title: { en: string; ar?: string };
  body: { en: string; ar?: string } | null;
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

export interface PreferenceItem {
  category: string;
  /** Cannot be switched off by the user (organization policy). */
  required: boolean;
  channels: Record<'in_app' | 'email', { enabled: boolean; default: boolean }>;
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
