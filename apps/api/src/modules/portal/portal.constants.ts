/** Resource type and built-in template of the client's decision on a shared deliverable revision. */
export const CLIENT_APPROVAL_RESOURCE = 'client_deliverable';
export const CLIENT_APPROVAL_TEMPLATE_KEY = 'client-approval';

/** What staff can share with a client. `content_version` is reserved for the content approvals (task 3.3). */
export const SHAREABLE_TYPES = ['milestone', 'deliverable', 'comment'] as const;
export type ShareableType = (typeof SHAREABLE_TYPES)[number];

/** Realtime: the only resource type a client socket may subscribe to, and the event pushed into it. */
export const PORTAL_REALTIME_TYPE = 'portal_project';
export const PORTAL_REALTIME_EVENT = 'portal.changed';
