import { isEmailLocale, type EmailLocale } from './templates/invitation.js';
import { categoryOf, type NotificationCategory } from './catalog.js';

/** Outbox `event_type` of the generic "please notify these people" event raised by `notify()`. */
export const NOTIFICATION_REQUESTED = 'notification.requested' as const;

export const NOTIFY_LIMITS = {
  recipients: 500,
  title: 200,
  body: 2000,
  link: 500,
  dedupKey: 200,
  dataBytes: 8192,
} as const;

export interface LocalizedText {
  en: string;
  /** Falls back to `en` when absent. */
  ar?: string;
}

/** A recipient resolved by the API at notify time: an ACTIVE member of the organization. */
export interface NotificationRecipient {
  userId: string;
  email: string;
  locale: EmailLocale;
}

export interface NotificationResource {
  type: string;
  id: string;
}

/** What a feature module hands to `NotificationsService.notify` (recipients are user ids). */
export interface NotifyInput {
  /** `<domain>.<action>`, lower case, e.g. `approval.requested`. */
  eventType: string;
  /** User ids. Duplicates are ignored; users who are not active members of the organization are dropped. */
  recipients: readonly string[];
  title: LocalizedText;
  body?: LocalizedText;
  /** App-relative path the notification opens (`/approvals/<id>`). Never an absolute URL. */
  link?: string;
  /** The thing the notification is about (also usable for realtime subscriptions). */
  resource?: NotificationResource;
  /** Extra structured, non-secret context (JSON, at most 8 KiB). */
  data?: Record<string, unknown>;
  /** Overrides the default category derived from `eventType`. */
  category?: NotificationCategory;
  /**
   * Identity of the event for deduplication, together with the recipient: the second `notify` with the same
   * key creates nothing. Defaults to the outbox event id, which already makes redelivery idempotent; pass a
   * domain key (for example `approval:<id>:step:2`) to also suppress repeated calls.
   */
  dedupKey?: string;
}

/** Payload of the `notification.requested` outbox event (what the worker consumes). */
export interface NotificationRequest {
  version: 1;
  eventType: string;
  category: NotificationCategory;
  title: LocalizedText;
  body?: LocalizedText;
  link?: string;
  resource?: NotificationResource;
  data: Record<string, unknown>;
  dedupKey?: string;
  /** Display name of the organization, for e-mail copy (resolved by the API; the worker may not read organizations). */
  organizationName?: string;
  recipients: NotificationRecipient[];
}

export class InvalidNotificationError extends Error {
  override readonly name = 'InvalidNotificationError';
}

const EVENT_TYPE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]+$/;
const RELATIVE_LINK = /^\/([^/\\].*)?$/;
const RESOURCE_TYPE = /^[a-z][a-z0-9_]{0,39}$/;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function text(
  value: unknown,
  field: string,
  max: number,
  required: boolean,
): LocalizedText | undefined {
  if (value === undefined || value === null) {
    if (required) throw new InvalidNotificationError(`${field} is required`);
    return undefined;
  }
  if (!isObject(value) || typeof value.en !== 'string' || value.en.trim() === '') {
    throw new InvalidNotificationError(`${field}.en must be a non-empty string`);
  }
  if (value.ar !== undefined && (typeof value.ar !== 'string' || value.ar.trim() === '')) {
    throw new InvalidNotificationError(`${field}.ar must be a non-empty string when present`);
  }
  if (value.en.length > max || (typeof value.ar === 'string' && value.ar.length > max)) {
    throw new InvalidNotificationError(`${field} is longer than ${max} characters`);
  }
  return { en: value.en, ...(typeof value.ar === 'string' ? { ar: value.ar } : {}) };
}

/** Validates the caller-facing part of a notification (everything except the resolved recipients). */
export function validateNotifyContent(
  input: Omit<NotifyInput, 'recipients'>,
): Omit<NotificationRequest, 'recipients' | 'version'> {
  if (
    typeof input.eventType !== 'string' ||
    !EVENT_TYPE.test(input.eventType) ||
    input.eventType.length > 100
  ) {
    throw new InvalidNotificationError('eventType must look like "approval.requested"');
  }
  const title = text(input.title, 'title', NOTIFY_LIMITS.title, true)!;
  const body = text(input.body, 'body', NOTIFY_LIMITS.body, false);
  if (input.link !== undefined) {
    if (
      typeof input.link !== 'string' ||
      !RELATIVE_LINK.test(input.link) ||
      input.link.length > NOTIFY_LIMITS.link
    ) {
      throw new InvalidNotificationError('link must be an app-relative path such as "/tasks/123"');
    }
  }
  if (input.resource !== undefined) {
    const r = input.resource;
    if (
      !isObject(r) ||
      typeof r.type !== 'string' ||
      !RESOURCE_TYPE.test(r.type) ||
      typeof r.id !== 'string' ||
      !UUID.test(r.id)
    ) {
      throw new InvalidNotificationError('resource must be { type: "task", id: <uuid> }');
    }
  }
  if (input.dedupKey !== undefined) {
    if (
      typeof input.dedupKey !== 'string' ||
      input.dedupKey.length < 1 ||
      input.dedupKey.length > NOTIFY_LIMITS.dedupKey
    ) {
      throw new InvalidNotificationError(`dedupKey must be 1-${NOTIFY_LIMITS.dedupKey} characters`);
    }
  }
  const data = input.data ?? {};
  if (!isObject(data)) throw new InvalidNotificationError('data must be an object');
  if (Buffer.byteLength(JSON.stringify(data), 'utf8') > NOTIFY_LIMITS.dataBytes) {
    throw new InvalidNotificationError(`data is larger than ${NOTIFY_LIMITS.dataBytes} bytes`);
  }
  let category: NotificationCategory;
  try {
    category = categoryOf(input.eventType, input.category);
  } catch (error) {
    throw new InvalidNotificationError((error as Error).message);
  }
  return {
    eventType: input.eventType,
    category,
    title,
    ...(body ? { body } : {}),
    ...(input.link !== undefined ? { link: input.link } : {}),
    ...(input.resource
      ? { resource: { type: input.resource.type, id: input.resource.id.toLowerCase() } }
      : {}),
    data: data as Record<string, unknown>,
    ...(input.dedupKey !== undefined ? { dedupKey: input.dedupKey } : {}),
  };
}

/**
 * Strictly parses an outbox payload. Anything malformed is a permanent error for the event (it can never
 * succeed), so the worker dead-letters it instead of retrying.
 */
export function parseNotificationRequest(payload: unknown): NotificationRequest {
  if (!isObject(payload) || payload.version !== 1) {
    throw new InvalidNotificationError('unsupported notification request version');
  }
  const content = validateNotifyContent({
    eventType: payload.eventType as string,
    title: payload.title as LocalizedText,
    ...(payload.body !== undefined ? { body: payload.body as LocalizedText } : {}),
    ...(payload.link !== undefined ? { link: payload.link as string } : {}),
    ...(payload.resource !== undefined
      ? { resource: payload.resource as NotificationResource }
      : {}),
    ...(payload.data !== undefined ? { data: payload.data as Record<string, unknown> } : {}),
    ...(payload.category !== undefined
      ? { category: payload.category as NotificationCategory }
      : {}),
    ...(payload.dedupKey !== undefined ? { dedupKey: payload.dedupKey as string } : {}),
  });
  const list = payload.recipients;
  if (!Array.isArray(list) || list.length === 0 || list.length > NOTIFY_LIMITS.recipients) {
    throw new InvalidNotificationError(
      `recipients must hold 1-${NOTIFY_LIMITS.recipients} entries`,
    );
  }
  const seen = new Set<string>();
  const recipients: NotificationRecipient[] = [];
  for (const r of list as unknown[]) {
    if (!isObject(r) || typeof r.userId !== 'string' || !UUID.test(r.userId)) {
      throw new InvalidNotificationError('recipient.userId must be a uuid');
    }
    if (typeof r.email !== 'string' || !EMAIL.test(r.email) || r.email.length > 254) {
      throw new InvalidNotificationError('recipient.email is not an e-mail address');
    }
    if (!isEmailLocale(r.locale))
      throw new InvalidNotificationError('recipient.locale must be en or ar');
    const userId = r.userId.toLowerCase();
    if (seen.has(userId)) continue;
    seen.add(userId);
    recipients.push({ userId, email: r.email, locale: r.locale });
  }
  const organizationName =
    typeof payload.organizationName === 'string'
      ? payload.organizationName.slice(0, 200)
      : undefined;
  return {
    version: 1,
    ...content,
    ...(organizationName ? { organizationName } : {}),
    recipients,
  };
}

/** Text in the viewer's locale (Arabic falls back to English). */
export const pickText = (text: LocalizedText, locale: string): string =>
  locale === 'ar' && text.ar ? text.ar : text.en;
