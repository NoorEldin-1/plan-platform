import type { InvitationDeliveryConfig } from './config.js';
import { open, SealError } from './seal.js';
import type { DeliveryLedger } from './ledger.js';
import { isEmailLocale, renderInvitationEmail, type EmailLocale } from './templates/invitation.js';
import type { EmailTransport } from './transport.js';

/** Outbox `event_type` values that mean "send an invitation e-mail". */
export const INVITATION_EVENT_TYPES = {
  created: 'invitation.created',
  resent: 'invitation.resent',
} as const;

export type InvitationEventType =
  (typeof INVITATION_EVENT_TYPES)[keyof typeof INVITATION_EVENT_TYPES];

export const isInvitationEmailEvent = (eventType: string): eventType is InvitationEventType =>
  eventType === INVITATION_EVENT_TYPES.created || eventType === INVITATION_EVENT_TYPES.resent;

/**
 * Payload of `invitation.created` / `invitation.resent`. It never holds the raw token: only `sealedToken`
 * (AES-GCM, bound to `invitationId`), which the delivery side opens with the shared key.
 */
export interface InvitationEmailPayload {
  invitationId: string;
  email: string;
  locale: EmailLocale;
  organizationName: string;
  inviterName: string | null;
  roleName: string;
  /** ISO-8601 instant. */
  expiresAt: string;
  sealedToken: string;
}

/** The part of an `outbox_events` row the e-mail handler needs. */
export interface OutboxEventLike {
  id: string;
  organizationId: string;
  eventType: string;
  payload: unknown;
}

export class InvalidInvitationEventError extends Error {
  override readonly name = 'InvalidInvitationEventError';
}

export interface InvitationEmailDeps {
  transport: EmailTransport;
  ledger: DeliveryLedger;
  config: InvitationDeliveryConfig;
}

export type SendResult =
  { status: 'sent'; messageId: string } | { status: 'duplicate' } | { status: 'in_progress' };

const EMAIL_SHAPE = /^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]+$/;
const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

export function parseInvitationPayload(payload: unknown): InvitationEmailPayload {
  const p = (typeof payload === 'object' && payload !== null ? payload : {}) as Record<
    string,
    unknown
  >;
  const bad = (what: string): never => {
    throw new InvalidInvitationEventError(`Invalid invitation event payload: ${what}`);
  };
  if (!str(p.invitationId)) bad('invitationId');
  if (!str(p.email) || !EMAIL_SHAPE.test(p.email) || p.email.length > 254) bad('email');
  if (!isEmailLocale(p.locale)) bad('locale');
  if (!str(p.organizationName)) bad('organizationName');
  if (p.inviterName !== null && p.inviterName !== undefined && typeof p.inviterName !== 'string')
    bad('inviterName');
  if (!str(p.roleName)) bad('roleName');
  if (!str(p.expiresAt) || Number.isNaN(Date.parse(p.expiresAt))) bad('expiresAt');
  if (!str(p.sealedToken)) bad('sealedToken');
  return {
    invitationId: p.invitationId as string,
    email: p.email as string,
    locale: p.locale as EmailLocale,
    organizationName: p.organizationName as string,
    inviterName: (p.inviterName as string | null | undefined) ?? null,
    roleName: p.roleName as string,
    expiresAt: p.expiresAt as string,
    sealedToken: p.sealedToken as string,
  };
}

/**
 * Handler for `invitation.created` / `invitation.resent` outbox events (the worker calls it).
 *
 * - Idempotent on the outbox event id: a redelivered event does not send a second e-mail.
 * - A failed send releases the claim and rethrows so the outbox retries with backoff.
 * - A payload that can never succeed (malformed, token that cannot be opened) throws
 *   `InvalidInvitationEventError`; the caller should dead-letter rather than retry it forever.
 */
export async function sendInvitationEmail(
  event: OutboxEventLike,
  deps: InvitationEmailDeps,
): Promise<SendResult> {
  if (!isInvitationEmailEvent(event.eventType)) {
    throw new InvalidInvitationEventError(`Unsupported event type: ${event.eventType}`);
  }
  const payload = parseInvitationPayload(event.payload);

  let token: string;
  try {
    token = open(deps.config.sealKey, payload.sealedToken, payload.invitationId);
  } catch (error) {
    if (error instanceof SealError)
      throw new InvalidInvitationEventError('The invitation token could not be opened');
    throw error;
  }

  const key = `email:invitation:${event.id}`;
  const claim = await deps.ledger.claim(key);
  if (claim === 'already_sent') return { status: 'duplicate' };
  if (claim === 'in_progress') return { status: 'in_progress' };

  try {
    const rendered = renderInvitationEmail({
      locale: payload.locale,
      organizationName: payload.organizationName,
      inviterName: payload.inviterName,
      roleName: payload.roleName,
      acceptUrl: `${deps.config.appUrl}/invites/${encodeURIComponent(token)}`,
      expiresAt: new Date(payload.expiresAt),
    });
    const sent = await deps.transport.send({
      to: payload.email,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      headers: { 'X-PLAN-Event-Id': event.id, 'Auto-Submitted': 'auto-generated' },
    });
    await deps.ledger.markSent(key);
    return { status: 'sent', messageId: sent.messageId };
  } catch (error) {
    await deps.ledger.release(key);
    throw error;
  }
}
