'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import { getNotificationsApi } from '../../../lib/notifications/api.server';
import type { MarkedItem, NotificationsApi } from '../../../lib/notifications/api';
import type {
  Channel,
  NotificationPage,
  NotificationTab,
  PreferenceItem,
  PushDevices,
  PushSetup,
} from '../../../lib/notifications/model';

/**
 * Server actions behind the notification center. They run on the server with the session's access token (the
 * browser never sees it) and Next verifies the request origin (CSRF); the API only ever touches the caller's own
 * notifications.
 */
const run = <T>(fn: (api: NotificationsApi) => Promise<T>): Promise<ActionResult<T>> =>
  toActionResult(async () => fn(await getNotificationsApi()));

export async function markReadAction(id: string): Promise<ActionResult<MarkedItem>> {
  return run((api) => api.markRead(id));
}
export async function markUnreadAction(id: string): Promise<ActionResult<MarkedItem>> {
  return run((api) => api.markUnread(id));
}
export async function markAllReadAction(): Promise<
  ActionResult<{ updated: number; unreadCount: number }>
> {
  return run((api) => api.markAllRead());
}
export async function listNotificationsAction(input: {
  status?: NotificationTab;
  cursor?: string;
}): Promise<ActionResult<NotificationPage>> {
  return run((api) => api.list({ ...input, limit: 30 }));
}
export async function pushSetupAction(): Promise<ActionResult<PushSetup>> {
  return run((api) => api.pushSetup());
}
export async function savePushAction(input: {
  endpoint: string;
  p256dh: string;
  auth: string;
}): Promise<ActionResult<PushDevices>> {
  return run((api) => api.savePush(input));
}
export async function removePushAction(endpoint: string): Promise<ActionResult<PushDevices>> {
  return run((api) => api.removePush(endpoint));
}
export async function setPreferenceAction(input: {
  category: string;
  channel: Channel;
  enabled: boolean;
}): Promise<ActionResult<PreferenceItem[]>> {
  return run((api) => api.setPreference(input));
}
