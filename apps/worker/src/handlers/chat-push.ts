import type { PrismaClient } from '@plan/database';
import type { PushPayload, WebPushSender } from '@plan/notifications';
import { CHAT_PUSH_REQUESTED, chatPushRequest, type ChatPushKind } from '@plan/validation';
import type { Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import type { EventHandler } from './registry.js';

export interface ChatPushDeps {
  db: PrismaClient;
  /** Absent: web push is not set up here, the events are done without sending anything. */
  sender?: WebPushSender | undefined;
  logger?: Logger;
}

const AT_ONCE = 20;

const TEXT: Record<'en' | 'ar', Record<ChatPushKind, (where: string | null) => string>> = {
  en: {
    mention: (w) => (w ? `Mentioned you in ${w}` : 'Mentioned you'),
    thread: (w) => (w ? `Replied in a thread in ${w}` : 'Replied in a thread'),
    direct: () => 'Sent you a message',
  },
  ar: {
    mention: (w) => (w ? `أشار إليك في ${w}` : 'أشار إليك'),
    thread: (w) => (w ? `رد في محادثة فرعية في ${w}` : 'رد في محادثة فرعية'),
    direct: () => 'أرسل لك رسالة',
  },
};

/**
 * Shows a new chat message on the devices of the people it is for, while Plane is closed there. Names only: the text
 * stays in Plane. Somebody who read it meanwhile, or left the organization, is skipped. Best effort: the notification
 * inside Plane is the reliable one, so a push service that fails is not tried again.
 */
export function createChatPushHandler({ db, sender, logger }: ChatPushDeps): EventHandler {
  return {
    name: 'chat-push',
    eventTypes: [CHAT_PUSH_REQUESTED],
    async handle(event) {
      const parsed = chatPushRequest.safeParse(event.payload);
      if (!sender || !parsed.success) return;
      const { channelId, seq, author, where, recipients } = parsed.data;
      const org = event.organizationId;
      const devices = await inTenant(
        db,
        org,
        (tx) => tx.$queryRaw<
          { id: string; user_id: string; endpoint: string; p256dh: string; auth: string }[]
        >`
          SELECT s."id", s."user_id", s."endpoint", s."p256dh", s."auth"
            FROM "push_subscriptions" s
            JOIN "memberships" m ON m."organization_id" = s."organization_id" AND m."user_id" = s."user_id"
                                AND m."status" = 'active'
            LEFT JOIN "chat_channel_members" cm
              ON cm."organization_id" = s."organization_id" AND cm."channel_id" = ${channelId}::uuid
             AND cm."user_id" = s."user_id"
           WHERE s."organization_id" = ${org}::uuid
             AND s."user_id" = ANY(${recipients.map((r) => r.userId)}::uuid[])
             AND COALESCE(cm."last_read_seq", 0) < ${seq}`,
      );
      const of = new Map(recipients.map((r) => [r.userId, r]));
      const gone: string[] = [];
      let failed = 0;
      for (let i = 0; i < devices.length; i += AT_ONCE)
        await Promise.all(
          devices.slice(i, i + AT_ONCE).map(async (d) => {
            const person = of.get(d.user_id)!;
            const payload: PushPayload = {
              title: author,
              body: TEXT[person.locale][person.kind](where),
              lang: person.locale,
              url: `/chat/${channelId}?m=${seq}`,
              tag: `chat:${channelId}`,
            };
            // The topic lets the push service keep only the newest one for a device that is off.
            const result = await sender.send(d, payload, channelId.replaceAll('-', ''));
            if (result === 'gone') gone.push(d.id);
            if (result === 'failed') failed += 1;
          }),
        );
      if (gone.length)
        await inTenant(db, org, (tx) =>
          tx.pushSubscription.deleteMany({ where: { organizationId: org, id: { in: gone } } }),
        );
      if (failed) logger?.warn('chat push failed', { eventId: event.id, failed });
    },
  };
}
