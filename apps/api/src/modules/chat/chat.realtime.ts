import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { withTenant, type PrismaClient } from '@plan/database';
import { realtimeRooms } from '@plan/notifications';
import { CHAT_EVENTS, type ChatMessageDto } from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { RealtimeService } from '../../realtime/realtime.service.js';
import { ResourceAuthorizers } from '../../realtime/resource-authorizers.js';
import { ChatAccess, type ChatSubject } from './chat.access.js';
import { listChannels } from './chat.list.js';

/** Room of one conversation. */
export const CHAT_CHANNEL_TYPE = 'chat_channel';
/** `subscribe { type: 'chat', id: <own organization id> }`: joins every conversation of the caller at once. */
export const CHAT_GROUP_TYPE = 'chat';

/**
 * Live delivery. A message is pushed whole, so a conversation with N readers costs no N reads. That is safe because a
 * room holds only sockets the access rule let in: they leave it at once when somebody is removed, and the gateway
 * re-authorizes the rooms of every socket periodically.
 */
@Injectable()
export class ChatRealtime implements OnModuleInit {
  private readonly logger = new Logger(ChatRealtime.name);

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly realtime: RealtimeService,
    private readonly authorizers: ResourceAuthorizers,
    private readonly access: ChatAccess,
  ) {}

  onModuleInit(): void {
    this.authorizers.register(CHAT_CHANNEL_TYPE, async (ctx) => {
      try {
        await this.tenant(ctx, (tx) => this.access.load(tx, ctx, ctx.resourceId));
        return true;
      } catch {
        return false;
      }
    });
    this.authorizers.registerGroup(CHAT_GROUP_TYPE, async (ctx) => {
      if (ctx.resourceId !== ctx.organizationId) return null;
      if (ctx.principal.membershipType !== 'internal') return null;
      const channels = await this.tenant(ctx, (tx) => listChannels(tx, ctx));
      return channels.map((c) => ({ type: CHAT_CHANNEL_TYPE, id: c.id }));
    });
  }

  private tenant<T>(subject: ChatSubject, fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
    return withTenant(subject.organizationId, subject.userId, fn, { db: this.db });
  }

  async message(
    organizationId: string,
    event: typeof CHAT_EVENTS.message | typeof CHAT_EVENTS.messageChanged,
    message: ChatMessageDto,
  ): Promise<void> {
    await this.send(
      realtimeRooms.resource(organizationId, CHAT_CHANNEL_TYPE, message.channelId),
      event,
      message,
    );
  }

  /** The reading position moved: the person's other tabs and devices clear their badge. */
  async read(
    organizationId: string,
    userId: string,
    data: { channelId: string; seq: number; unread: number },
  ): Promise<void> {
    await this.send(realtimeRooms.user(organizationId, userId), CHAT_EVENTS.read, data);
  }

  /** The list of these people changed; their client loads it and joins the new rooms. */
  async channelsChanged(organizationId: string, userIds: readonly string[]): Promise<void> {
    await Promise.all(
      [...new Set(userIds)].map((u) =>
        this.send(realtimeRooms.user(organizationId, u), CHAT_EVENTS.channels, {}),
      ),
    );
  }

  /** Something everybody in the conversation sees changed (name, topic, archive). */
  async channelChanged(organizationId: string, channelId: string): Promise<void> {
    await this.send(
      realtimeRooms.resource(organizationId, CHAT_CHANNEL_TYPE, channelId),
      CHAT_EVENTS.channels,
      { channelId },
    );
  }

  /** Stops delivery to somebody who was removed, before anything else is sent. */
  evict(organizationId: string, userId: string, channelId: string): void {
    this.realtime.evictFromResource(organizationId, userId, CHAT_CHANNEL_TYPE, channelId);
  }

  /** Best effort: a missed push is recovered by the client's catch-up. */
  private async send(room: string, event: string, data: unknown): Promise<void> {
    try {
      await this.realtime.publish(room, event, data);
    } catch (error) {
      this.logger.warn(`chat push failed: ${String(error)}`);
    }
  }
}
