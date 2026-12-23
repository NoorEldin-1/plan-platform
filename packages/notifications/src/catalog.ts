/**
 * Notification categories: what a user can switch on/off (spec: "per-user preferences") and the icon family
 * the web notification center uses. Event types are `<domain>.<action>` strings owned by the task that raises
 * them (for example `approval.requested`); this catalog only maps them to a category.
 */
export const NOTIFICATION_CHANNELS = ['in_app', 'email'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export interface CategoryDefinition {
  /** Default for a user who never touched the preference. */
  defaults: Record<NotificationChannel, boolean>;
  /** Organization policy: neither channel can be switched off (security alerts, critical approvals). */
  required: boolean;
}

export const NOTIFICATION_CATEGORIES = {
  approval: { defaults: { in_app: true, email: true }, required: false },
  mention: { defaults: { in_app: true, email: true }, required: false },
  task: { defaults: { in_app: true, email: false }, required: false },
  chat: { defaults: { in_app: true, email: false }, required: false },
  deadline: { defaults: { in_app: true, email: true }, required: false },
  publish: { defaults: { in_app: true, email: true }, required: false },
  critical: { defaults: { in_app: true, email: true }, required: true },
  security: { defaults: { in_app: true, email: true }, required: true },
  system: { defaults: { in_app: true, email: true }, required: false },
} as const satisfies Record<string, CategoryDefinition>;

export type NotificationCategory = keyof typeof NOTIFICATION_CATEGORIES;

export const NOTIFICATION_CATEGORY_KEYS = Object.keys(
  NOTIFICATION_CATEGORIES,
) as NotificationCategory[];

export const isNotificationCategory = (value: unknown): value is NotificationCategory =>
  typeof value === 'string' && Object.hasOwn(NOTIFICATION_CATEGORIES, value);

/** Event-type prefixes that belong to a category other than their own name. */
const PREFIX_CATEGORY: Record<string, NotificationCategory> = {
  comment: 'mention',
  invitation: 'system',
  escalation: 'critical',
  social: 'publish',
};

/**
 * Category of an event type: an explicit `category` from the caller wins, then the prefix of the event type
 * (`approval.requested` -> `approval`), and anything unknown is `system`.
 */
export function categoryOf(eventType: string, explicit?: string): NotificationCategory {
  if (explicit !== undefined) {
    if (!isNotificationCategory(explicit))
      throw new Error(`Unknown notification category: ${explicit}`);
    return explicit;
  }
  const prefix = eventType.split('.')[0] ?? '';
  if (isNotificationCategory(prefix)) return prefix;
  return PREFIX_CATEGORY[prefix] ?? 'system';
}

export interface PreferenceRow {
  category: string;
  channel: string;
  enabled: boolean;
}

/**
 * Whether `channel` is on for a category: required categories are always on, otherwise the user's stored
 * choice, otherwise the category default.
 */
export function channelEnabled(
  category: NotificationCategory,
  channel: NotificationChannel,
  prefs: readonly PreferenceRow[],
): boolean {
  const def = NOTIFICATION_CATEGORIES[category];
  if (def.required) return true;
  const stored = prefs.find((p) => p.category === category && p.channel === channel);
  return stored ? stored.enabled : def.defaults[channel];
}
