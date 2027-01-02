export const packageName = '@plan/notifications' as const;

export {
  INVITATION_SEAL_PURPOSE,
  loadInvitationDeliveryConfig,
  loadSmtpConfig,
  NotificationsConfigError,
  type InvitationDeliveryConfig,
  type SmtpConfig,
} from './config.js';
export { deriveSealKey, open as openSealed, seal as sealValue, SealError } from './seal.js';
export {
  assertSafeMessage,
  createSmtpTransport,
  type EmailMessage,
  type EmailTransport,
  type SentEmail,
} from './transport.js';
export { createInMemoryLedger, type ClaimResult, type DeliveryLedger } from './ledger.js';
export {
  escapeHtml,
  isEmailLocale,
  renderInvitationEmail,
  singleLine,
  EMAIL_LOCALES,
  type EmailLocale,
  type InvitationEmailInput,
  type RenderedEmail,
} from './templates/invitation.js';
export {
  INVITATION_EVENT_TYPES,
  InvalidInvitationEventError,
  isInvitationEmailEvent,
  parseInvitationPayload,
  sendInvitationEmail,
  type InvitationEmailDeps,
  type InvitationEmailPayload,
  type InvitationEventType,
  type OutboxEventLike,
  type SendResult,
} from './invitation-email.js';

// Task 2.11: generic notifications, preferences catalog, realtime contract.
export {
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_KEYS,
  NOTIFICATION_CHANNELS,
  categoryOf,
  channelEnabled,
  isNotificationCategory,
  type CategoryDefinition,
  type NotificationCategory,
  type NotificationChannel,
  type PreferenceRow,
} from './catalog.js';
export {
  InvalidNotificationError,
  NOTIFICATION_REQUESTED,
  NOTIFY_LIMITS,
  parseNotificationRequest,
  pickText,
  validateNotifyContent,
  type LocalizedText,
  type NotificationRecipient,
  type NotificationRequest,
  type NotificationResource,
  type NotifyInput,
} from './notify.js';
export {
  REALTIME_CHANNEL,
  REALTIME_EVENTS,
  createRealtimePublisher,
  parseEnvelope,
  realtimeRooms,
  roomOrganization,
  type PublishClient,
  type RealtimeEnvelope,
  type RealtimePublisher,
} from './realtime.js';
export {
  UNSUBSCRIBE_TTL_DAYS,
  canUnsubscribe,
  makeUnsubscribeToken,
  readUnsubscribeToken,
  unsubscribeLinks,
  type UnsubscribeLinks,
  type UnsubscribeTarget,
} from './unsubscribe.js';
export { renderNotificationEmail, type NotificationEmailInput } from './templates/notification.js';
export {
  createWebPushSender,
  isPushAuth,
  isPushEndpoint,
  isPushPublicKey,
  loadPushPublicKey,
  loadWebPushConfig,
  type PushPayload,
  type PushResult,
  type PushSubscriptionKeys,
  type WebPushConfig,
  type WebPushSender,
} from './web-push.js';
