import { createHash } from 'node:crypto';
import { assertUuid, setTenantContext, type PrismaClient, type Tx } from '@plan/database';
import {
  InvalidNotificationError,
  REALTIME_EVENTS,
  canUnsubscribe,
  channelEnabled,
  makeUnsubscribeToken,
  parseNotificationRequest,
  pickText,
  realtimeRooms,
  renderNotificationEmail,
  unsubscribeLinks,
  type EmailTransport,
  type NotificationRecipient,
  type NotificationRequest,
  type RealtimePublisher,
} from '@plan/notifications';
import { PermanentDeliveryError, TransientDeliveryError } from '../errors.js';
import type { Logger } from '../logger.js';
import type { OutboxRecord } from '../outbox/types.js';
import type { EventHandler } from './registry.js';

export interface NotificationHandlerDeps {
  db: PrismaClient;
  transport: EmailTransport;
  /** Public web origin used to turn a relative notification link into the e-mail button URL. */
  appUrl: string;
  /** Seals the unsubscribe links of the e-mails. */
  unsubscribeKey: Buffer;
  /** Realtime fan-out (Valkey pub/sub). Best effort: a failure never fails the event. */
  realtime?: RealtimePublisher;
  logger?: Logger;
}

/** The notification as the realtime channel and the REST list expose it. */
export interface NotificationDto {
  id: string;
  eventType: string;
  category: string;
  title: { en: string; ar?: string };
  body: { en: string; ar?: string } | null;
  link: string | null;
  resourceType: string | null;
  resourceId: string | null;
  data: unknown;
  createdAt: string;
  readAt: string | null;
}

/** A 'pending' e-mail claim whose worker died is taken over after this long. */
const CLAIM_LEASE_MINUTES = 5;

/** Transaction for one recipient: app.org_id AND app.user_id (the recipient), as RLS on notifications demands. */
function asRecipient<T>(
  db: PrismaClient,
  organizationId: string,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  const orgId = assertUuid(organizationId, 'organizationId');
  const uid = assertUuid(userId, 'userId');
  return db.$transaction(
    async (tx) => {
      await setTenantContext(tx, { orgId, userId: uid });
      return fn(tx);
    },
    { timeout: 15_000, maxWait: 5_000 },
  );
}

/** One line, no control characters, bounded: stored for administrators, never a stack trace or a secret. */
/**
 * The Message-ID of the one e-mail a (recipient, dedup key) pair may ever produce. It is derived, not random, so the
 * value recorded in the claim row BEFORE the send is the value every retry of that send uses. If the worker dies after
 * the relay accepted the message but before the row said "sent", the re-claimed attempt sends the same Message-ID
 * and the receiving side (relay or mail client) can drop the repeat. SMTP cannot give exactly-once; this is the
 * strongest guard available without the relay's cooperation.
 */
export function notificationMessageId(
  orgId: string,
  recipientUserId: string,
  dedupKey: string,
): string {
  const digest = createHash('sha256')
    .update(`${orgId}\u0000${recipientUserId}\u0000${dedupKey}`)
    .digest('hex')
    .slice(0, 40);
  return `<notification.${digest}@plan.local>`;
}

export function describeDeliveryError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const line = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (line || 'delivery failed').slice(0, 500);
}

/** SMTP 5xx (mailbox unknown, rejected) will not succeed on retry; connection problems and 4xx will. */
export function isPermanentMailError(error: unknown): boolean {
  const code = (error as { responseCode?: unknown } | null)?.responseCode;
  return typeof code === 'number' && code >= 500 && code < 600;
}

interface RecipientOutcome {
  /** A transient e-mail failure: the whole event is retried (finished recipients are skipped on retry). */
  retry: boolean;
}

/**
 * `notification.requested` -> per recipient: the in-app notification (deduplicated by the database), the e-mail
 * (idempotent through its delivery record) and the realtime push. Preferences are applied here, so a muted
 * channel costs nothing. Delivery failures are RECORDED in `notification_deliveries` (visible to administrators)
 * and transient ones are retried by the outbox with backoff; a malformed payload is dead-lettered.
 */
export function createNotificationHandler(deps: NotificationHandlerDeps): EventHandler {
  const { db, transport, appUrl, unsubscribeKey, realtime, logger } = deps;

  async function deliverEmail(
    event: OutboxRecord,
    req: NotificationRequest,
    recipient: NotificationRecipient,
    dedupKey: string,
    notificationId: string | null,
  ): Promise<RecipientOutcome> {
    const orgId = event.organizationId;
    // Claim the delivery first (the unique record IS the lock): two workers handling the same (recipient,
    // dedup key) concurrently can never both send. A failed record is re-claimed by the retry; a 'pending'
    // claim whose worker died is taken over after CLAIM_LEASE_MINUTES.
    const messageId = notificationMessageId(orgId, recipient.userId, dedupKey);
    const claimed = await asRecipient(
      db,
      orgId,
      recipient.userId,
      (tx) => tx.$queryRaw<{ id: string }[]>`
        INSERT INTO notification_deliveries
          (organization_id, recipient_user_id, recipient_email, notification_id, event_type, dedup_key,
           channel, status, attempts, last_attempt_at, message_id)
        VALUES (${orgId}::uuid, ${recipient.userId}::uuid, ${recipient.email}, ${notificationId}::uuid,
                ${req.eventType}, ${dedupKey}, 'email', 'pending', 0, now(), ${messageId})
        ON CONFLICT (organization_id, recipient_user_id, dedup_key, channel) DO UPDATE
           SET status = 'pending', last_attempt_at = now(), updated_at = now(),
               recipient_email = EXCLUDED.recipient_email, message_id = EXCLUDED.message_id,
               notification_id = coalesce(EXCLUDED.notification_id, notification_deliveries.notification_id)
         WHERE notification_deliveries.status = 'failed'
            OR (notification_deliveries.status = 'pending'
                AND notification_deliveries.last_attempt_at < now() - make_interval(mins => ${CLAIM_LEASE_MINUTES}::int))
        RETURNING id`,
    );
    if (claimed.length === 0) {
      // Already sent (nothing to do) or being sent by another worker right now (come back later).
      const current = await asRecipient(
        db,
        orgId,
        recipient.userId,
        (tx) =>
          tx.$queryRaw<{ status: string }[]>`
          SELECT status FROM notification_deliveries
           WHERE organization_id = ${orgId}::uuid AND recipient_user_id = ${recipient.userId}::uuid
             AND dedup_key = ${dedupKey} AND channel = 'email'`,
      );
      return { retry: current[0]?.status === 'pending' };
    }

    const title = pickText(req.title, recipient.locale);
    const body = req.body ? pickText(req.body, recipient.locale) : undefined;
    const stop = canUnsubscribe(req.category)
      ? unsubscribeLinks(
          appUrl,
          makeUnsubscribeToken(unsubscribeKey, {
            organizationId: orgId,
            userId: recipient.userId,
            category: req.category,
          }),
        )
      : undefined;
    const rendered = renderNotificationEmail({
      locale: recipient.locale,
      organizationName: req.organizationName ?? 'Plane',
      title,
      ...(body ? { body } : {}),
      ...(req.link ? { url: `${appUrl}${req.link}` } : {}),
      ...(stop ? { unsubscribeUrl: stop.page } : {}),
    });

    let failure: unknown;
    try {
      await transport.send({
        to: recipient.email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        headers: { 'X-PLAN-Event-Id': event.id, ...stop?.headers },
        messageId,
      });
    } catch (error) {
      failure = error;
    }

    const status = failure === undefined ? 'sent' : 'failed';
    const lastError = failure === undefined ? null : describeDeliveryError(failure);
    await asRecipient(
      db,
      orgId,
      recipient.userId,
      (tx) => tx.$executeRaw`
        UPDATE notification_deliveries
           SET status = ${status}, attempts = attempts + 1, last_error = ${lastError},
               last_attempt_at = now(), updated_at = now(),
               sent_at = ${status === 'sent' ? new Date() : null}, message_id = ${messageId}
         WHERE organization_id = ${orgId}::uuid AND recipient_user_id = ${recipient.userId}::uuid
           AND dedup_key = ${dedupKey} AND channel = 'email'`,
    );
    if (failure === undefined) return { retry: false };
    logger?.warn('notification e-mail failed', {
      eventId: event.id,
      permanent: isPermanentMailError(failure),
      error: lastError,
    });
    return { retry: !isPermanentMailError(failure) };
  }

  async function handleRecipient(
    event: OutboxRecord,
    req: NotificationRequest,
    recipient: NotificationRecipient,
  ): Promise<RecipientOutcome> {
    const orgId = event.organizationId;
    const dedupKey = req.dedupKey ?? `evt:${event.id}`;

    // 1. Preferences + the in-app notification, atomically, as the recipient.
    const step = await asRecipient(db, orgId, recipient.userId, async (tx) => {
      const prefs = await tx.notificationPreference.findMany({
        where: { organizationId: orgId, userId: recipient.userId, category: req.category },
        select: { category: true, channel: true, enabled: true },
      });
      const withdrawn = await withdrawnApprover(tx, orgId, recipient.userId, req);
      const inApp = !withdrawn && channelEnabled(req.category, 'in_app', prefs);
      const email = !withdrawn && channelEnabled(req.category, 'email', prefs);
      if (!inApp)
        return {
          inApp,
          email,
          notification: null as NotificationDto | null,
          created: false,
          unread: 0,
        };

      const rows = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO notifications
          (organization_id, recipient_user_id, event_type, category, dedup_key, title, body, link,
           resource_type, resource_id, data)
        VALUES (${orgId}::uuid, ${recipient.userId}::uuid, ${req.eventType}, ${req.category}, ${dedupKey},
                ${JSON.stringify(req.title)}::jsonb, ${req.body ? JSON.stringify(req.body) : null}::jsonb,
                ${req.link ?? null}, ${req.resource?.type ?? null}, ${req.resource?.id ?? null}::uuid,
                ${JSON.stringify(req.data)}::jsonb)
        ON CONFLICT (organization_id, recipient_user_id, dedup_key) DO NOTHING
        RETURNING id`;
      const created = rows.length > 0;
      const row = await tx.notification.findUnique({
        where: {
          organizationId_recipientUserId_dedupKey: {
            organizationId: orgId,
            recipientUserId: recipient.userId,
            dedupKey,
          },
        },
      });
      if (!row) throw new Error('notification vanished after insert');
      const unread = await tx.notification.count({
        where: { organizationId: orgId, recipientUserId: recipient.userId, readAt: null },
      });
      const notification: NotificationDto = {
        id: row.id,
        eventType: row.eventType,
        category: row.category,
        title: row.title as NotificationDto['title'],
        body: row.body as NotificationDto['body'],
        link: row.link,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        data: row.data,
        createdAt: row.createdAt.toISOString(),
        readAt: row.readAt?.toISOString() ?? null,
      };
      return { inApp, email, notification, created, unread };
    });

    // 2. Realtime push (only for a notification this call created; a redelivery stays silent).
    if (step.created && step.notification && realtime) {
      try {
        await realtime.publish(
          realtimeRooms.user(orgId, recipient.userId),
          REALTIME_EVENTS.notificationCreated,
          { notification: step.notification, unreadCount: step.unread },
        );
      } catch (error) {
        logger?.warn('realtime publish failed', {
          eventId: event.id,
          error: describeDeliveryError(error),
        });
      }
    }

    // 3. E-mail.
    if (!step.email) return { retry: false };
    return deliverEmail(event, req, recipient, dedupKey, step.notification?.id ?? null);
  }

  return {
    name: 'notification',
    eventTypes: ['notification.requested'],
    async handle(event) {
      let req: NotificationRequest;
      try {
        req = parseNotificationRequest(event.payload);
      } catch (error) {
        if (error instanceof InvalidNotificationError)
          throw new PermanentDeliveryError(error.message);
        throw error;
      }

      let retry = false;
      let unexpected: unknown;
      for (const recipient of req.recipients) {
        try {
          const outcome = await handleRecipient(event, req, recipient);
          retry ||= outcome.retry;
        } catch (error) {
          if (isMembershipGone(error)) {
            // The member left between notify() and now: nothing to deliver, and retrying cannot help.
            logger?.warn('notification recipient is no longer a member', { eventId: event.id });
            continue;
          }
          unexpected ??= error;
        }
      }
      if (unexpected !== undefined) throw unexpected;
      if (retry) {
        throw new TransientDeliveryError('At least one notification e-mail could not be delivered');
      }
    },
  };
}

/**
 * A "please decide" ask for an approver who was withdrawn from the request before the ask was delivered (task 3.3b,
 * e.g. a client whose access to the content was removed): nothing is stored or sent, so the member never opens a
 * request that now answers 404. Pairs with the `approval.approver.withdrawn` retraction handler, which removes an
 * ask that was already delivered; between them the outcome does not depend on the order the two events run in.
 */
async function withdrawnApprover(
  tx: Tx,
  orgId: string,
  userId: string,
  req: NotificationRequest,
): Promise<boolean> {
  if (req.eventType !== 'approval.requested' || req.resource?.type !== 'approval_request')
    return false;
  const rows = await tx.$queryRaw<{ status: string }[]>`
    SELECT a.status::text AS status
      FROM approval_step_approvers a
      JOIN memberships m ON m.organization_id = a.organization_id AND m.id = a.membership_id
     WHERE a.organization_id = ${orgId}::uuid AND a.request_id = ${req.resource.id}::uuid
       AND m.user_id = ${userId}::uuid`;
  return rows.some((r) => r.status === 'closed') && !rows.some((r) => r.status === 'pending');
}

/** FK violation on (organization_id, recipient_user_id) -> memberships: the member left in the meantime. */
function isMembershipGone(error: unknown): boolean {
  const e = error as { message?: string; meta?: unknown } | null;
  const text = `${e?.message ?? ''} ${JSON.stringify(e?.meta ?? {})}`;
  return /23503|foreign key/i.test(text) && /member_fkey/.test(text);
}
