/**
 * Socket.IO surface. Clients never name rooms: a socket joins `org:<id>` (members, not clients) and
 * `org:<id>:user:<id>` at the handshake, and resource rooms only through a registered authorizer. Every inventory
 * below fails the suite when the code grows something it does not list.
 */

/** Resource types clients may subscribe to (the runtime ResourceAuthorizers registry) -> the table of its ids. */
export const REALTIME_TYPES: Readonly<Record<string, { table: string; note: string }>> = {
  task: { table: 'tasks', note: 'task authorizer: same rule as GET /tasks/:id' },
  deliverable: {
    table: 'deliverables',
    note: 'deliverable authorizer: project visibility of its project',
  },
  project: { table: 'projects', note: 'project authorizer: same rule as GET /projects/:id' },
  portal_project: {
    table: 'projects',
    note: 'client portal: an active client grant on the project',
  },
};

/** Production call sites that address a room (`realtimeRooms.<builder>(...)`), see inventory/sources.ts. */
export const REALTIME_PRODUCERS: Readonly<Record<string, string>> = {
  'apps/api/src/modules/comments/comments.service.ts resource(row.resourceType)':
    "comment.* to the commented resource's room, the actor's own organization",
  'apps/api/src/modules/notifications/notifications.service.ts user':
    'notification.read to the acting user only',
  'apps/api/src/modules/portal/portal.events.ts resource(PORTAL_REALTIME_TYPE)':
    'portal project room (authorizer re-checked periodically)',
  'apps/api/src/modules/portal/portal.events.ts user': "portal events to one client's user room",
  "apps/api/src/modules/tasks/transitions/task-approval.hook.ts resource('task')":
    'task status after an approval decision',
  "apps/api/src/modules/tasks/transitions/task-transitions.service.ts resource('task')":
    'task status changes',
  'apps/worker/src/handlers/notification.ts user':
    "notification.created to the recipient's user room of the event's organization",
};

/**
 * Event names observed on the realtime bus while the suites run. An event the ledger does not know fails the run;
 * the room it went to must belong to the organization of the request that caused it.
 */
export const REALTIME_EVENTS: Readonly<Record<string, string>> = {
  'comment.created': 'resource room',
  'comment.updated': 'resource room',
  'comment.deleted': 'resource room',
  'notification.created': 'user room',
  'notification.read': 'user room',
  'task.status_changed': 'resource room',
  'portal.changed': 'portal project room',
  'portal.access_revoked': "the revoked client's user room",
};
