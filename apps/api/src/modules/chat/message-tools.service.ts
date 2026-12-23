import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import {
  CHAT_EVENTS,
  CHAT_PINS_MAX,
  CHAT_REACTIONS_MAX,
  type ChatFileDto,
  type ChatFilesQuery,
  type ChatMessageDto,
  type ChatSearchDto,
  type ChatSearchQuery,
  type ReactToChatMessageInput,
} from '@plan/validation';
import { normalizeText } from '@plan/search';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { ChatAccess, assertStaff } from './chat.access.js';
import { messageDeleted, readOnlyChannel, tooManyPins, tooManyReactions } from './chat.errors.js';
import { listChannels } from './chat.list.js';
import { ChatRealtime } from './chat.realtime.js';
import { attachmentStatus, toMessageDtos, type MessageRow } from './message.dto.js';

/**
 * Words of a search, each matched from its beginning; punctuation separates them and Arabic letters are folded as they
 * are in the index.
 */
export function searchTerms(q: string): string | null {
  const words = normalizeText(q)
    .match(/[\p{L}\p{N}\p{M}]+/gu)
    ?.slice(0, 8);
  return words?.length ? words.map((w) => `'${w}':*`).join(' & ') : null;
}

/** What people do with a message besides writing it: reactions, pins, and finding it (or its files) again. */
@Injectable()
export class ChatMessageToolsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly access: ChatAccess,
    private readonly live: ChatRealtime,
  ) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    assertStaff(actor);
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /** One message as it is now (a link, or a file whose scan just finished). */
  async get(actor: Actor, id: string): Promise<ChatMessageDto> {
    return this.run(actor, async (tx) => {
      const { row } = await this.access.loadMessage(tx, actor, id);
      return (await toMessageDtos(tx, [row]))[0]!;
    });
  }

  /** Sets or takes back one reaction; asking for what is already so changes nothing and tells nobody. */
  async react(actor: Actor, id: string, input: ReactToChatMessageInput): Promise<ChatMessageDto> {
    return this.mark(actor, id, async (tx, row) => {
      const where = {
        organizationId: actor.organizationId,
        messageId: id,
        userId: actor.userId,
        emoji: input.emoji,
      };
      if ((await tx.chatReaction.count({ where })) > 0 === input.on) return null;
      const next = await this.access.touch(tx, row);
      if (!input.on) {
        await tx.chatReaction.deleteMany({ where });
        return next;
      }
      // Counted under the channel lock `touch` holds, so the limit is exact.
      const used = await tx.chatReaction.findMany({
        where: { organizationId: actor.organizationId, messageId: id },
        distinct: ['emoji'],
        select: { emoji: true },
      });
      if (used.length >= CHAT_REACTIONS_MAX && !used.some((r) => r.emoji === input.emoji))
        throw tooManyReactions();
      await tx.chatReaction.createMany({
        data: [{ ...where, channelId: row.channelId }],
        skipDuplicates: true,
      });
      return next;
    });
  }

  /** Anybody who can write in the conversation can pin and unpin. */
  async pin(actor: Actor, id: string, pinned: boolean): Promise<ChatMessageDto> {
    return this.mark(actor, id, async (tx, row) => {
      if ((row.pinnedAt !== null) === pinned) return null;
      const next = await this.access.touch(tx, row, {
        pinnedAt: pinned ? new Date() : null,
        pinnedByUserId: pinned ? actor.userId : null,
      });
      if (pinned) {
        const count = await tx.chatMessage.count({
          where: {
            organizationId: actor.organizationId,
            channelId: row.channelId,
            pinnedAt: { not: null },
          },
        });
        if (count > CHAT_PINS_MAX) throw tooManyPins();
      }
      return next;
    });
  }

  /** `change` returns the new row, or null when there was nothing to do. */
  private async mark(
    actor: Actor,
    id: string,
    change: (tx: Tx, row: MessageRow) => Promise<MessageRow | null>,
  ): Promise<ChatMessageDto> {
    const { dto, changed } = await this.run(actor, async (tx) => {
      const { row, ch } = await this.access.loadMessage(tx, actor, id);
      if (row.deletedAt) throw messageDeleted();
      if (ch.readOnly) throw readOnlyChannel();
      const next = await change(tx, row);
      return { dto: (await toMessageDtos(tx, [next ?? row]))[0]!, changed: next !== null };
    });
    if (changed) await this.live.message(actor.organizationId, CHAT_EVENTS.messageChanged, dto);
    return dto;
  }

  /** Newest pin first. */
  async pins(actor: Actor, channelId: string): Promise<ChatMessageDto[]> {
    return this.run(actor, async (tx) => {
      await this.access.load(tx, actor, channelId);
      const rows = await tx.chatMessage.findMany({
        where: {
          organizationId: actor.organizationId,
          channelId,
          pinnedAt: { not: null },
          deletedAt: null,
        },
        orderBy: { pinnedAt: 'desc' },
        take: CHAT_PINS_MAX,
      });
      return toMessageDtos(tx, rows);
    });
  }

  /** Files sent in the conversation, newest first. */
  async files(
    actor: Actor,
    channelId: string,
    q: ChatFilesQuery,
  ): Promise<{ items: ChatFileDto[]; hasMore: boolean }> {
    return this.run(actor, async (tx) => {
      await this.access.load(tx, actor, channelId);
      const older = q.before === undefined ? Prisma.empty : Prisma.sql`AND m."seq" < ${q.before}`;
      const rows = await tx.$queryRaw<
        {
          id: string;
          file_name: string;
          mime: string;
          size: number;
          status: string;
          message_id: string;
          seq: number;
          author_user_id: string;
          display_name: string;
          created_at: Date;
        }[]
      >(Prisma.sql`
        SELECT f."id", f."file_name", COALESCE(f."detected_mime", f."declared_mime") AS "mime",
               f."size_bytes"::float8 AS "size", f."status"::text AS "status", m."id" AS "message_id", m."seq",
               m."author_user_id", u."display_name", m."created_at"
          FROM "chat_attachments" a
          JOIN "chat_messages" m ON m."organization_id" = a."organization_id" AND m."id" = a."message_id"
          JOIN "files" f ON f."organization_id" = a."organization_id" AND f."id" = a."file_id"
          JOIN "users" u ON u."id" = m."author_user_id"
         WHERE a."organization_id" = ${actor.organizationId}::uuid AND a."channel_id" = ${channelId}::uuid
           AND m."deleted_at" IS NULL ${older}
         ORDER BY m."seq" DESC, a."position" LIMIT ${q.limit + 1}`);
      return {
        items: rows.slice(0, q.limit).map((r) => ({
          id: r.id,
          name: r.file_name,
          mimeType: r.mime,
          sizeBytes: r.size,
          status: attachmentStatus(r.status),
          messageId: r.message_id,
          seq: r.seq,
          author: { userId: r.author_user_id, displayName: r.display_name },
          createdAt: r.created_at.toISOString(),
        })),
        hasMore: rows.length > q.limit,
      };
    });
  }

  /** Newest first, only in conversations of the caller's list (or one they can open), replies included. */
  async search(actor: Actor, q: ChatSearchQuery): Promise<ChatSearchDto> {
    const terms = searchTerms(q.q);
    return this.run(actor, async (tx) => {
      if (q.channelId) await this.access.load(tx, actor, q.channelId);
      if (!terms) return { items: [], hasMore: false };
      const channels = q.channelId
        ? [q.channelId]
        : (await listChannels(tx, actor)).map((c) => c.id);
      const from = q.fromUserId
        ? Prisma.sql`AND m."author_user_id" = ${q.fromUserId}::uuid`
        : Prisma.empty;
      const before = q.before
        ? Prisma.sql`AND m."created_at" < ${new Date(q.before)}::timestamptz`
        : Prisma.empty;
      const ids = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT m."id" FROM "chat_messages" m
         WHERE m."organization_id" = ${actor.organizationId}::uuid AND m."channel_id" = ANY(${channels}::uuid[])
           AND m."deleted_at" IS NULL AND m."search_vector" @@ to_tsquery('simple'::regconfig, ${terms})
           ${from} ${before}
         ORDER BY m."created_at" DESC, m."id" LIMIT ${q.limit + 1}`);
      const order = new Map(ids.slice(0, q.limit).map((r, i) => [r.id, i]));
      const rows = await tx.chatMessage.findMany({
        where: { organizationId: actor.organizationId, id: { in: [...order.keys()] } },
      });
      rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
      return { items: await toMessageDtos(tx, rows), hasMore: ids.length > q.limit };
    });
  }
}
