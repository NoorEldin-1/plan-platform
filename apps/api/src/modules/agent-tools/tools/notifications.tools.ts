import {
  listDeliveriesQuery,
  listNotificationsQuery,
  setPreferenceBody,
} from '../../notifications/notifications.schemas.js';
import { NotificationsService } from '../../notifications/notifications.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const id = idParam('Notification id (uuid; use list_notifications)');

/** The signed-in user's own notification center (no permission: it only ever sees the caller's rows). */
export const NOTIFICATIONS_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'list_notifications',
    module: 'notifications',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /notifications',
    description:
      "The signed-in user's notifications, newest first; status all, unread or read (cursor paging). Use it for 'what did I miss'.",
    input: routeInput({}, listNotificationsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listNotificationsQuery);
      return svc(NotificationsService).list(actor, rest);
    },
  }),
  tool({
    name: 'count_unread_notifications',
    module: 'notifications',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /notifications/unread-count',
    description: 'How many unread notifications the signed-in user has.',
    input: routeInput({}),
    run: (actor) => svc(NotificationsService).unreadCount(actor),
  }),
  tool({
    name: 'mark_all_notifications_read',
    module: 'notifications',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /notifications/read-all',
    description: "Mark all of the signed-in user's notifications as read.",
    input: routeInput({}),
    run: (actor) => svc(NotificationsService).markAllRead(actor),
  }),
  tool({
    name: 'mark_notification_read',
    module: 'notifications',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /notifications/:id/read',
    description: 'Mark one notification as read.',
    input: routeInput({ id }),
    run: (actor, args) => svc(NotificationsService).setRead(actor, args.id.toLowerCase(), true),
  }),
  tool({
    name: 'mark_notification_unread',
    module: 'notifications',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'POST /notifications/:id/unread',
    description: 'Mark one notification as unread again (to come back to it later).',
    input: routeInput({ id }),
    run: (actor, args) => svc(NotificationsService).setRead(actor, args.id.toLowerCase(), false),
  }),
  tool({
    name: 'get_notification_preferences',
    module: 'notifications',
    kind: 'read',
    sensitive: false,
    permission: null,
    route: 'GET /notifications/preferences',
    description:
      "The signed-in user's notification settings: which categories reach them on which channel (in-app, email...).",
    input: routeInput({}),
    run: (actor) => svc(NotificationsService).preferences(actor),
  }),
  tool({
    name: 'set_notification_preference',
    module: 'notifications',
    kind: 'write',
    sensitive: false,
    permission: null,
    route: 'PUT /notifications/preferences',
    description:
      'Turn one notification category on or off for one channel for the signed-in user (see get_notification_preferences for the names).',
    input: routeInput({}, setPreferenceBody),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], setPreferenceBody);
      return svc(NotificationsService).setPreference(actor, rest);
    },
  }),
  tool({
    name: 'list_notification_deliveries',
    module: 'notifications',
    kind: 'read',
    sensitive: false,
    permission: 'org.manage',
    gate: 'org',
    route: 'GET /notifications/deliveries',
    description:
      'For administrators: notification delivery records (failed by default, or pending/sent) to diagnose emails that did not arrive.',
    input: routeInput({}, listDeliveriesQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], listDeliveriesQuery);
      return svc(NotificationsService).deliveries(actor, rest);
    },
  }),
];
