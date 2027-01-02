import {
  NOTIFICATION_CATEGORIES,
  isNotificationCategory,
  type NotificationCategory,
} from './catalog.js';
import { SealError, open, seal } from './seal.js';

/** HKDF purpose of the key (see `deriveSealKey`): a key of its own, so no other sealed value can pass for a token. */
export const UNSUBSCRIBE_SEAL_PURPOSE = 'notification-unsubscribe';
const AAD = 'unsubscribe:v1';
/** How long the link of an e-mail keeps working. */
export const UNSUBSCRIBE_TTL_DAYS = 180;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Who stops what: one person, in one organization, the e-mails of one category. */
export interface UnsubscribeTarget {
  organizationId: string;
  userId: string;
  category: NotificationCategory;
}

/** Sealed (encrypted and signed): the address in an e-mail shows neither the ids nor the category. */
export function makeUnsubscribeToken(
  key: Buffer,
  target: UnsubscribeTarget,
  now: Date = new Date(),
): string {
  const exp = Math.floor(now.getTime() / 1000) + UNSUBSCRIBE_TTL_DAYS * 86_400;
  const payload = { o: target.organizationId, u: target.userId, c: target.category, exp };
  return seal(key, JSON.stringify(payload), AAD);
}

/** Null for anything that is not a live token of ours; the reason is never told. */
export function readUnsubscribeToken(
  key: Buffer,
  token: unknown,
  now: Date = new Date(),
): UnsubscribeTarget | null {
  if (typeof token !== 'string' || token.length > 600) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(open(key, token, AAD));
  } catch (error) {
    if (error instanceof SealError || error instanceof SyntaxError) return null;
    throw error;
  }
  const p = raw as { o?: unknown; u?: unknown; c?: unknown; exp?: unknown } | null;
  if (typeof p?.o !== 'string' || !UUID.test(p.o)) return null;
  if (typeof p.u !== 'string' || !UUID.test(p.u)) return null;
  if (!isNotificationCategory(p.c) || !canUnsubscribe(p.c)) return null;
  if (typeof p.exp !== 'number' || p.exp <= now.getTime() / 1000) return null;
  return { organizationId: p.o, userId: p.u, category: p.c };
}

/** Required categories (security alerts, escalations) have no switch in Preferences, so they get no link either. */
export const canUnsubscribe = (category: NotificationCategory): boolean =>
  !NOTIFICATION_CATEGORIES[category].required;

export interface UnsubscribeLinks {
  /** The page a person opens from the e-mail. */
  page: string;
  /** RFC 2369 + RFC 8058: the mail program's own "unsubscribe" button sends a POST to the address. */
  headers: Record<string, string>;
}

export function unsubscribeLinks(appUrl: string, token: string): UnsubscribeLinks {
  const query = `token=${encodeURIComponent(token)}`;
  return {
    page: `${appUrl}/unsubscribe?${query}`,
    headers: {
      'List-Unsubscribe': `<${appUrl}/api/v1/notifications/unsubscribe?${query}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}
