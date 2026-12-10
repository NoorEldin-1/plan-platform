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
