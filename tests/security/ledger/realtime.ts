/**
 * Socket.IO surface. Clients never name rooms: a socket joins `org:<id>` (members, not clients) and
 * `org:<id>:user:<id>` at the handshake, and resource rooms only through a registered authorizer. Every inventory
 * below fails the suite when the code grows something it does not list.
 */

/** Resource types clients may subscribe to (the runtime ResourceAuthorizers registry) -> the table of its ids. */
export const REALTIME_TYPES: Readonly<
  Record<
    string,
    {
      table: string;
      note: string;
      /** Open to every member of the staff: it only ever joins what the caller may already read. */
      staff?: true;
    }
  >
> = {
  task: { table: 'tasks', note: 'task authorizer: same rule as GET /tasks/:id' },
  deliverable: {
    table: 'deliverables',
    note: 'deliverable authorizer: project visibility of its project',
  },
  chat_channel: {
    table: 'chat_channels',
    note: 'ChatAccess: same rule as GET /chat/channels/:id (private: members only)',
  },
  chat: {
    table: 'organizations',
    note: "group: joins the caller's own conversations; the id must be the socket's organization",
    staff: true,
  },
  project: { table: 'projects', note: 'project authorizer: same rule as GET /projects/:id' },
  portal_project: {
    table: 'projects',
    note: 'client portal: an active client grant on the project',
  },
};

/** Production call sites that address a room (`realtimeRooms.<builder>(...)`), see inventory/sources.ts. */
export const REALTIME_PRODUCERS: Readonly<Record<string, string>> = {
  'apps/api/src/modules/chat/chat.realtime.ts resource(CHAT_CHANNEL_TYPE)':
    'chat messages to the conversation room (access rule re-checked periodically)',
  'apps/api/src/modules/chat/chat.realtime.ts user':
    'reading position and list changes to one person',
  'apps/api/src/modules/projects/project-items.service.ts user':
    'tells a removed project member that their list of conversations changed',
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
  'apps/worker/src/handlers/chat-project-list.ts user':
    'an empty "load your list again" to the people of the project that changed',
  "apps/worker/src/handlers/chat-project-updates.ts resource('chat_channel')":
    'a project update to the conversation of that project',
  "apps/worker/src/handlers/file-scan.ts resource('chat_channel')":
    'scan result of an attached file to the conversation it was uploaded to',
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
  'chat.message': 'conversation room',
  'chat.message_changed': 'conversation room',
  'chat.read': "the reader's own user room",
  'chat.channels': 'user room, or the conversation room',
  'chat.file': 'conversation room',
  'resource.typing': 'a room the sending socket is in',
  'notification.read': 'user room',
  'task.status_changed': 'resource room',
  'portal.changed': 'portal project room',
  'portal.access_revoked': "the revoked client's user room",
};
