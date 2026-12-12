import { Inject, Injectable, Logger } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient, type Tx } from '@plan/database';
import {
  InvalidNotificationError,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_KEYS,
  NOTIFICATION_REQUESTED,
  REALTIME_EVENTS,
  isEmailLocale,
  realtimeRooms,
  validateNotifyContent,
  type NotificationRecipient,
  type NotificationRequest,
  type NotifyInput,
} from '@plan/notifications';
import { DB } from '../../database/database.module.js';
import { decodeCursor, encodeCursor } from '../audit/audit.cursor.js';
import type { Actor } from '../organizations/actor.js';
import { notFound, ORG_ERROR, unprocessable } from '../organizations/errors.js';
import { RealtimeService } from '../../realtime/realtime.service.js';
import type {
  DeliveryPage,
  ListDeliveriesQuery,
  ListNotificationsQuery,
  NotificationItem,
  NotificationPage,
  PreferenceItem,
  SetPreferenceBody,
} from './notifications.schemas.js';

export const NOTIFICATION_ERROR = { CATEGORY_REQUIRED: 'NOTIFICATION_CATEGORY_REQUIRED' } as const;

export interface NotifyContext {
  organizationId: string;
  correlationId?: string | undefined;
}

export interface NotifyResult {
  /** Outbox event id; null when nobody was eligible (no active member among the recipients). */
  eventId: string | null;
  /** Recipients that will be notified (active members, de-duplicated). */
  recipientCount: number;
}

type NotificationRow = Prisma.NotificationGetPayload<object>;

const toItem = (row: NotificationRow): NotificationItem => ({
  id: row.id,
  eventType: row.eventType,
  category: row.category,
  title: row.title as NotificationItem['title'],
  body: row.body as NotificationItem['body'],
  link: row.link,
  resourceType: row.resourceType,
  resourceId: row.resourceId,
  data: row.data,
  createdAt: row.createdAt.toISOString(),
  readAt: row.readAt?.toISOString() ?? null,
});

/**
 * Notifications for the signed-in user (inbox, read state, preferences), the administrator's view of delivery
 * failures, and `notify()`: the one call other modules use to raise a notification.
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly realtime: RealtimeService,
  ) {}

  /**
   * Raises a notification for `input.recipients` INSIDE the caller's transaction: it commits or rolls back with
   * the change that caused it (transactional outbox). Nothing is delivered here: the worker turns the
   * `notification.requested` event into per-recipient in-app notifications (deduplicated by the database),
   * e-mails (honouring preferences) and a realtime push.
   *
   * Recipients are resolved here, under the caller's tenant context: only ACTIVE members of the organization
   * are kept, so a user of another organization can never be notified through this call.
   * @throws InvalidNotificationError for a malformed notification (a programming error of the caller).
   */
  async notify(tx: Tx, ctx: NotifyContext, input: NotifyInput): Promise<NotifyResult> {
    const { recipients: _ignored, ...content } = input;
    const validated = validateNotifyContent(content);
    const ids = [...new Set(input.recipients.map((r) => r.toLowerCase()))];
    if (ids.length === 0) return { eventId: null, recipientCount: 0 };
    if (ids.length > 500)
      throw new InvalidNotificationError('at most 500 recipients per notify() call');

    const members = await tx.membership.findMany({
      where: { organizationId: ctx.organizationId, userId: { in: ids }, status: 'active' },
      select: { user: { select: { id: true, email: true, locale: true } } },
    });
    const recipients: NotificationRecipient[] = members.map((m) => ({
      userId: m.user.id,
      email: m.user.email,
      locale: isEmailLocale(m.user.locale) ? m.user.locale : 'en',
    }));
    if (recipients.length === 0) return { eventId: null, recipientCount: 0 };

    const org = await tx.organization.findUnique({
      where: { id: ctx.organizationId },
      select: { name: true },
    });
    const request: NotificationRequest = {
      version: 1,
      ...validated,
      ...(org ? { organizationName: org.name } : {}),
      recipients,
    };
    const event = await tx.outboxEvent.create({
      data: {
        organizationId: ctx.organizationId,
        eventType: NOTIFICATION_REQUESTED,
        resourceId: validated.resource?.id ?? null,
        payload: request as unknown as Prisma.InputJsonValue,
        correlationId: ctx.correlationId ?? null,
      },
      select: { id: true },
    });
    return { eventId: event.id, recipientCount: recipients.length };
  }

  async list(actor: Actor, query: ListNotificationsQuery): Promise<NotificationPage> {
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const { rows, unreadCount } = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const rows = await tx.notification.findMany({
          where: {
            organizationId: actor.organizationId,
            recipientUserId: actor.userId,
            ...(query.status === 'unread' ? { readAt: null } : {}),
            ...(query.status === 'read' ? { readAt: { not: null } } : {}),
            ...(after
              ? {
                  OR: [
                    { createdAt: { lt: after.createdAt } },
                    { createdAt: after.createdAt, id: { lt: after.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
        });
        return { rows, unreadCount: await this.unread(tx, actor) };
      },
      { db: this.db },
    );
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toItem),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
      unreadCount,
    };
  }

  async unreadCount(actor: Actor): Promise<{ unreadCount: number }> {
    const unreadCount = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) => this.unread(tx, actor),
      { db: this.db },
    );
    return { unreadCount };
  }

  /** Marks one notification read or unread. 404 for a missing id AND for somebody else's (RLS hides it). */
  async setRead(
    actor: Actor,
    id: string,
    read: boolean,
  ): Promise<NotificationItem & { unreadCount: number }> {
    const { row, unreadCount } = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const updated = await tx.notification.updateMany({
          where: { id, organizationId: actor.organizationId, recipientUserId: actor.userId },
          data: { readAt: read ? new Date() : null },
        });
        if (updated.count === 0) return { row: null, unreadCount: 0 };
        const row = await tx.notification.findUniqueOrThrow({ where: { id } });
        return { row, unreadCount: await this.unread(tx, actor) };
      },
      { db: this.db },
    );
    if (!row) throw notFound('Notification');
    await this.broadcastRead(actor, { id, readAt: row.readAt?.toISOString() ?? null, unreadCount });
    return { ...toItem(row), unreadCount };
  }

  async markAllRead(actor: Actor): Promise<{ updated: number; unreadCount: number }> {
    const updated = await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) =>
        (
          await tx.notification.updateMany({
            where: {
              organizationId: actor.organizationId,
              recipientUserId: actor.userId,
              readAt: null,
            },
            data: { readAt: new Date() },
          })
        ).count,
      { db: this.db },
    );
    await this.broadcastRead(actor, { all: true, unreadCount: 0 });
    return { updated, unreadCount: 0 };
  }

  async preferences(actor: Actor): Promise<PreferenceItem[]> {
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.notificationPreference.findMany({
          where: { organizationId: actor.organizationId, userId: actor.userId },
        }),
      { db: this.db },
    );
    return NOTIFICATION_CATEGORY_KEYS.map((category) => {
      const def = NOTIFICATION_CATEGORIES[category];
      const state = (channel: 'in_app' | 'email') => {
        const stored = rows.find((r) => r.category === category && r.channel === channel);
        return {
          enabled: def.required ? true : (stored?.enabled ?? def.defaults[channel]),
          default: def.defaults[channel],
        };
      };
      return {
        category,
        required: def.required,
        channels: { in_app: state('in_app'), email: state('email') },
      };
    });
  }

  async setPreference(actor: Actor, body: SetPreferenceBody): Promise<PreferenceItem[]> {
    const def = NOTIFICATION_CATEGORIES[body.category as keyof typeof NOTIFICATION_CATEGORIES];
    if (def.required && !body.enabled) {
      throw unprocessable(
        NOTIFICATION_ERROR.CATEGORY_REQUIRED,
        'This category is required by organization policy and cannot be turned off',
      );
    }
    await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.notificationPreference.upsert({
          where: {
            organizationId_userId_category_channel: {
              organizationId: actor.organizationId,
              userId: actor.userId,
              category: body.category,
              channel: body.channel,
            },
          },
          create: {
            organizationId: actor.organizationId,
            userId: actor.userId,
            category: body.category,
            channel: body.channel,
            enabled: body.enabled,
          },
          update: { enabled: body.enabled },
        }),
      { db: this.db },
    );
    return this.preferences(actor);
  }

  /** Administrators: delivery records (default: failures), newest first. */
  async deliveries(actor: Actor, query: ListDeliveriesQuery): Promise<DeliveryPage> {
    const after = query.cursor ? decodeCursor(query.cursor) : undefined;
    const rows = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) =>
        tx.notificationDelivery.findMany({
          where: {
            organizationId: actor.organizationId,
            status: query.status,
            ...(after
              ? {
                  OR: [
                    { createdAt: { lt: after.createdAt } },
                    { createdAt: after.createdAt, id: { lt: after.id } },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: query.limit + 1,
        }),
      { db: this.db },
    );
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((d) => ({
        id: d.id,
        recipientUserId: d.recipientUserId,
        recipientEmail: d.recipientEmail,
        notificationId: d.notificationId,
        eventType: d.eventType,
        channel: d.channel,
        status: d.status,
        attempts: d.attempts,
        lastError: d.lastError,
        lastAttemptAt: d.lastAttemptAt?.toISOString() ?? null,
        sentAt: d.sentAt?.toISOString() ?? null,
        createdAt: d.createdAt.toISOString(),
      })),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
    };
  }

  private unread(tx: Tx, actor: Actor): Promise<number> {
    return tx.notification.count({
      where: { organizationId: actor.organizationId, recipientUserId: actor.userId, readAt: null },
    });
  }

  /** Keeps the user's other tabs in sync. Best effort: the REST state is already committed. */
  private async broadcastRead(actor: Actor, data: Record<string, unknown>): Promise<void> {
    try {
      await this.realtime.publish(
        realtimeRooms.user(actor.organizationId, actor.userId),
        REALTIME_EVENTS.notificationRead,
        data,
      );
    } catch (error) {
      this.logger.warn(`realtime publish failed: ${(error as Error).message}`);
    }
  }
}

export { ORG_ERROR };
