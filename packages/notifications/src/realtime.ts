/**
 * Realtime fan-out contract shared by every process that produces events (API, worker) and the API's
 * Socket.IO gateway that delivers them. Producers publish a JSON envelope on ONE Valkey pub/sub channel; the
 * gateway subscribes and emits to the named Socket.IO room. Room names are ALWAYS prefixed with the organization
 * id and are built only by the helpers below, so a producer cannot address a room outside its tenant by accident
 * and a client can never name a room at all (it asks to subscribe to a typed resource of ITS organization).
 */
export const REALTIME_CHANNEL = 'plan:realtime';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEGMENT = /^[a-z][a-z0-9_]{0,39}$/;

function uuid(value: string, what: string): string {
  if (!UUID.test(value)) throw new Error(`${what} must be a uuid`);
  return value.toLowerCase();
}

export const realtimeRooms = {
  /** Everybody currently connected for the organization (members only). */
  org: (orgId: string): string => `org:${uuid(orgId, 'orgId')}`,
  /** One user's private room inside one organization. */
  user: (orgId: string, userId: string): string =>
    `org:${uuid(orgId, 'orgId')}:user:${uuid(userId, 'userId')}`,
  /** A resource (project, task, ...) of the organization; joinable only through an authorizer. */
  resource: (orgId: string, type: string, id: string): string => {
    if (!SEGMENT.test(type)) throw new Error('resource type must be lower_snake_case');
    return `org:${uuid(orgId, 'orgId')}:res:${type}:${uuid(id, 'resource id')}`;
  },
};

/** Organization id a room belongs to (every valid room starts with `org:<uuid>`). */
export function roomOrganization(room: string): string | undefined {
  const m = /^org:([0-9a-f-]{36})(?::|$)/.exec(room);
  return m && UUID.test(m[1]!) ? m[1]!.toLowerCase() : undefined;
}

export interface RealtimeEnvelope {
  room: string;
  /** Event name delivered to clients, e.g. `notification.created`. */
  event: string;
  data: unknown;
}

/** Event names this package publishes (feature modules add their own). */
export const REALTIME_EVENTS = {
  notificationCreated: 'notification.created',
  notificationRead: 'notification.read',
} as const;

export interface PublishClient {
  publish(channel: string, message: string): Promise<unknown>;
}

export interface RealtimePublisher {
  publish(room: string, event: string, data: unknown): Promise<void>;
}

const EVENT_NAME = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;

export function createRealtimePublisher(client: PublishClient): RealtimePublisher {
  return {
    async publish(room, event, data) {
      if (roomOrganization(room) === undefined)
        throw new Error('room must belong to an organization');
      if (!EVENT_NAME.test(event))
        throw new Error('event name must look like "notification.created"');
      const envelope: RealtimeEnvelope = { room, event, data };
      await client.publish(REALTIME_CHANNEL, JSON.stringify(envelope));
    },
  };
}

/** Defensive parse of what arrives on the channel (anything else is dropped by the gateway). */
export function parseEnvelope(raw: string): RealtimeEnvelope | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { room, event, data } = value as Record<string, unknown>;
  if (typeof room !== 'string' || typeof event !== 'string' || roomOrganization(room) === undefined)
    return undefined;
  if (!EVENT_NAME.test(event)) return undefined;
  return { room, event, data };
}
