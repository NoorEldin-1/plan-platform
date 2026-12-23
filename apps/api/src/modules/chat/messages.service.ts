import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient, type Tx } from '@plan/database';
import {
  CHAT_EVENTS,
  RichTextError,
  sanitizeRichText,
  type ChatChangesDto,
  type ChatMessageDto,
  type ChatMessagePageDto,
  type ChatMessagesQuery,
  type ChatRepliesQuery,
  type ChatRevisionDto,
  type RichDoc,
  type SanitizedRichText,
  type SendChatMessageInput,
  type UpdateChatMessageInput,
} from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { assertNoLegalHold } from '../legal-holds/legal-hold.guard.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { Actor } from '../organizations/actor.js';
import { forbidden, notFound, staleVersion } from '../organizations/errors.js';
import { ChatAccess, assertStaff, type LoadedChannel } from './chat.access.js';
import { ChatChannelsService } from './channels.service.js';
import {
  invalidMessage,
  invalidParent,
  isDuplicate,
  messageDeleted,
  readOnlyChannel,
} from './chat.errors.js';
import { ChatRealtime } from './chat.realtime.js';

type MessageRow = Prisma.ChatMessageGetPayload<object>;

const EMPTY_DOC: RichDoc = { type: 'doc', content: [] };
const EXCERPT = 200;
/** More changes than this while away: loading the newest page again is cheaper than replaying them. */
const MAX_CHANGES = 200;

@Injectable()
export class ChatMessagesService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly access: ChatAccess,
    private readonly channels: ChatChannelsService,
    private readonly live: ChatRealtime,
    private readonly notifications: NotificationsService,
  ) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    assertStaff(actor);
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private sanitize(body: unknown): SanitizedRichText {
    try {
      return sanitizeRichText(body);
    } catch (e) {
      if (e instanceof RichTextError) throw invalidMessage(e.code, e.message);
      throw e;
    }
  }

  // ---- reads -----------------------------------------------------------------------------------

  async page(actor: Actor, channelId: string, q: ChatMessagesQuery): Promise<ChatMessagePageDto> {
    return this.run(actor, async (tx) => {
      await this.access.load(tx, actor, channelId);
      const forward = q.after !== undefined;
      const seq = forward
        ? { gt: q.after! }
        : q.before !== undefined
          ? { lt: q.before }
          : undefined;
      const rows = await tx.chatMessage.findMany({
        where: {
          organizationId: actor.organizationId,
          channelId,
          parentId: null,
          ...(seq ? { seq } : {}),
        },
        orderBy: { seq: forward ? 'asc' : 'desc' },
        take: q.limit + 1,
      });
      const items = rows.slice(0, q.limit);
      if (!forward) items.reverse();
      return { items: await this.toDtos(tx, items), hasMore: rows.length > q.limit };
    });
  }

  /** Everything sent, edited or deleted after `since`, in order: what a device missed while it was offline. */
  async changes(actor: Actor, channelId: string, since: number): Promise<ChatChangesDto> {
    return this.run(actor, async (tx) => {
      const { row } = await this.access.load(tx, actor, channelId);
      const rows = await tx.chatMessage.findMany({
        where: { organizationId: actor.organizationId, channelId, changeNo: { gt: since } },
        orderBy: { changeNo: 'asc' },
        take: MAX_CHANGES + 1,
      });
      if (rows.length > MAX_CHANGES) return { items: [], lastChange: row.lastChange, reset: true };
      // The list may already hold a change committed after `row` was read.
      const lastChange = Math.max(row.lastChange, rows.at(-1)?.changeNo ?? 0);
      return { items: await this.toDtos(tx, rows), lastChange, reset: false };
    });
  }

  async replies(actor: Actor, id: string, q: ChatRepliesQuery): Promise<ChatMessagePageDto> {
    return this.run(actor, async (tx) => {
      await this.loadMessage(tx, actor, id);
      const rows = await tx.chatMessage.findMany({
        where: { organizationId: actor.organizationId, parentId: id, seq: { gt: q.after } },
        orderBy: { seq: 'asc' },
        take: q.limit + 1,
      });
      return {
        items: await this.toDtos(tx, rows.slice(0, q.limit)),
        hasMore: rows.length > q.limit,
      };
    });
  }

  /** Earlier versions of an edited or deleted message: its author only. */
  async history(actor: Actor, id: string): Promise<ChatRevisionDto[]> {
    return this.run(actor, async (tx) => {
      const { row } = await this.loadMessage(tx, actor, id);
      if (row.authorUserId !== actor.userId) throw forbidden();
      const revisions = await tx.chatMessageRevision.findMany({
        where: { organizationId: actor.organizationId, messageId: id },
        orderBy: { revision: 'asc' },
      });
      return revisions.map((r) => ({
        revision: r.revision,
        body: r.body as unknown as RichDoc,
        editedAt: r.createdAt.toISOString(),
      }));
    });
  }

  // ---- writes ----------------------------------------------------------------------------------

  async send(
    actor: Actor,
    channelId: string,
    input: SendChatMessageInput,
  ): Promise<ChatMessageDto> {
    const clean = this.sanitize(input.body);
    const org = actor.organizationId;
    const sent = async (tx: Tx): Promise<MessageRow | null> =>
      tx.chatMessage.findFirst({
        where: {
          organizationId: org,
          channelId,
          authorUserId: actor.userId,
          clientId: input.clientId,
        },
      });
    try {
      const { dto, fresh } = await this.run(actor, async (tx) => {
        const ch = await this.access.loadWritable(tx, actor, channelId);
        const again = await sent(tx);
        if (again) return { dto: (await this.toDtos(tx, [again]))[0]!, fresh: false };
        if (input.parentId) await this.assertParent(tx, org, channelId, input.parentId);
        const eligible = clean.mentions.filter((u) => u !== actor.userId);
        const mentioned = eligible.length
          ? await this.channels.eligible(tx, org, ch, eligible)
          : [];
        const id = randomUUID();
        const root = input.parentId ? 0 : 1;
        // The channel row is locked from here to the commit, so everything slow happens before this statement.
        await tx.$executeRaw`
          WITH ch AS (
            UPDATE "chat_channels"
               SET "last_seq" = "last_seq" + 1, "last_change" = "last_change" + 1,
                   "root_count" = "root_count" + ${root}, "last_message_at" = now()
             WHERE "organization_id" = ${org}::uuid AND "id" = ${channelId}::uuid
             RETURNING "last_seq", "root_count", "last_change"),
          msg AS (
            INSERT INTO "chat_messages" ("id", "organization_id", "channel_id", "seq", "root_no", "change_no",
                                         "parent_id", "author_user_id", "client_id", "body", "body_text")
            SELECT ${id}::uuid, ${org}::uuid, ${channelId}::uuid, ch."last_seq", ch."root_count", ch."last_change",
                   ${input.parentId ?? null}::uuid, ${actor.userId}::uuid, ${input.clientId}::uuid,
                   ${JSON.stringify(clean.doc)}::jsonb, ${clean.text}
              FROM ch)
          INSERT INTO "chat_channel_members" ("organization_id", "channel_id", "user_id", "joined",
                                              "last_read_seq", "read_root_no")
          SELECT ${org}::uuid, ${channelId}::uuid, ${actor.userId}::uuid, ${ch.kind === 'channel'},
                 ch."last_seq", ch."root_count" FROM ch
          ON CONFLICT ("organization_id", "channel_id", "user_id") DO UPDATE
            SET "joined" = "chat_channel_members"."joined" OR EXCLUDED."joined",
                "last_read_seq" = GREATEST("chat_channel_members"."last_read_seq", EXCLUDED."last_read_seq"),
                "read_root_no" = GREATEST("chat_channel_members"."read_root_no", EXCLUDED."read_root_no")`;
        const row = await tx.chatMessage.findUniqueOrThrow({ where: { id } });
        const dto = (await this.toDtos(tx, [row]))[0]!;
        if (mentioned.length) await this.mention(tx, actor, ch, row, dto, mentioned);
        return { dto, fresh: true };
      });
      if (fresh) await this.live.message(org, CHAT_EVENTS.message, dto);
      return dto;
    } catch (e) {
      // The same message arrived twice at the same moment: both requests get the one that was stored.
      if (isDuplicate(e)) {
        const stored = await this.run(actor, async (tx) => {
          const row = await sent(tx);
          return row ? (await this.toDtos(tx, [row]))[0]! : null;
        });
        if (stored) return stored;
      }
      throw e;
    }
  }

  async update(actor: Actor, id: string, input: UpdateChatMessageInput): Promise<ChatMessageDto> {
    const clean = this.sanitize(input.body);
    const dto = await this.run(actor, async (tx) => {
      const { row, ch } = await this.loadMessage(tx, actor, id);
      if (row.authorUserId !== actor.userId) throw forbidden('Only the author can edit a message');
      if (row.deletedAt) throw messageDeleted();
      if (ch.readOnly) throw readOnlyChannel();
      if (input.expectedVersion !== undefined && input.expectedVersion !== row.version)
        throw staleVersion('Message');
      const updated = await this.change(tx, actor, row, {
        body: clean.doc as unknown as Prisma.InputJsonValue,
        bodyText: clean.text,
        editedAt: new Date(),
      });
      const next = (await this.toDtos(tx, [updated]))[0]!;
      const others = clean.mentions.filter((u) => u !== actor.userId);
      if (others.length) {
        const known = new Set(
          (
            await tx.chatMention.findMany({
              where: { organizationId: actor.organizationId, messageId: id },
              select: { mentionedUserId: true },
            })
          ).map((m) => m.mentionedUserId),
        );
        const added = await this.channels.eligible(
          tx,
          actor.organizationId,
          ch,
          others.filter((u) => !known.has(u)),
        );
        if (added.length) await this.mention(tx, actor, ch, updated, next, added);
      }
      return next;
    });
    await this.live.message(actor.organizationId, CHAT_EVENTS.messageChanged, dto);
    return dto;
  }

  /** The author, or somebody who manages the channel. The text disappears for everybody and stays in the history. */
  async remove(actor: Actor, id: string): Promise<void> {
    const dto = await this.run(actor, async (tx) => {
      const { row, ch } = await this.loadMessage(tx, actor, id);
      if (row.authorUserId !== actor.userId && !ch.canManage) throw forbidden();
      if (row.deletedAt) throw messageDeleted();
      if (ch.readOnly) throw readOnlyChannel();
      await assertNoLegalHold(tx, actor.organizationId, {
        projectId: ch.row.projectId,
        userIds: [row.authorUserId],
      });
      const updated = await this.change(tx, actor, row, {
        body: EMPTY_DOC as unknown as Prisma.InputJsonValue,
        bodyText: '',
        deletedAt: new Date(),
        deletedByUserId: actor.userId,
      });
      return (await this.toDtos(tx, [updated]))[0]!;
    });
    await this.live.message(actor.organizationId, CHAT_EVENTS.messageChanged, dto);
  }

  /** Moves the reading position forward (never back) and tells the person's other devices. */
  async markRead(actor: Actor, channelId: string, seq: number): Promise<{ unread: number }> {
    const { unread, position } = await this.run(actor, async (tx) => {
      const { row } = await this.access.load(tx, actor, channelId);
      const upTo = Math.min(seq, row.lastSeq);
      const at = upTo
        ? await tx.chatMessage.findFirst({
            where: { organizationId: actor.organizationId, channelId, seq: { lte: upTo } },
            orderBy: { seq: 'desc' },
            select: { rootNo: true },
          })
        : null;
      const [me] = await tx.$queryRaw<{ last_read_seq: number; read_root_no: number }[]>`
        INSERT INTO "chat_channel_members" ("organization_id", "channel_id", "user_id", "joined",
                                            "last_read_seq", "read_root_no")
        VALUES (${actor.organizationId}::uuid, ${channelId}::uuid, ${actor.userId}::uuid, false, ${upTo},
                ${at?.rootNo ?? 0})
        ON CONFLICT ("organization_id", "channel_id", "user_id") DO UPDATE
          SET "last_read_seq" = GREATEST("chat_channel_members"."last_read_seq", EXCLUDED."last_read_seq"),
              "read_root_no" = GREATEST("chat_channel_members"."read_root_no", EXCLUDED."read_root_no")
        RETURNING "last_read_seq", "read_root_no"`;
      return {
        unread: Math.max(0, row.rootCount - me!.read_root_no),
        position: me!.last_read_seq,
      };
    });
    await this.live.read(actor.organizationId, actor.userId, { channelId, seq: position, unread });
    return { unread };
  }

  // ---- internals -------------------------------------------------------------------------------

  private async loadMessage(
    tx: Tx,
    actor: Actor,
    id: string,
  ): Promise<{ row: MessageRow; ch: LoadedChannel }> {
    const row = await tx.chatMessage.findFirst({
      where: { id, organizationId: actor.organizationId },
    });
    if (!row) throw notFound('Message');
    return { row, ch: await this.access.load(tx, actor, row.channelId) };
  }

  private async assertParent(tx: Tx, org: string, channelId: string, id: string): Promise<void> {
    const parent = await tx.chatMessage.findFirst({
      where: { id, organizationId: org, channelId, parentId: null, deletedAt: null },
      select: { id: true },
    });
    if (!parent) throw invalidParent();
  }

  /** Stores the old body in the history and the new state under the next change number. */
  private async change(
    tx: Tx,
    actor: Actor,
    row: MessageRow,
    data: Prisma.ChatMessageUpdateManyMutationInput,
  ): Promise<MessageRow> {
    const ch = await tx.chatChannel.update({
      where: { id: row.channelId },
      data: { lastChange: { increment: 1 } },
      select: { lastChange: true },
    });
    const changed = await tx.chatMessage.updateMany({
      where: {
        id: row.id,
        organizationId: actor.organizationId,
        version: row.version,
        deletedAt: null,
      },
      data: { ...data, version: row.version + 1, changeNo: ch.lastChange },
    });
    if (changed.count !== 1) throw staleVersion('Message');
    await tx.chatMessageRevision.create({
      data: {
        organizationId: actor.organizationId,
        messageId: row.id,
        revision: row.version,
        body: row.body as Prisma.InputJsonValue,
        editedByUserId: actor.userId,
      },
    });
    return tx.chatMessage.findUniqueOrThrow({ where: { id: row.id } });
  }

  private async mention(
    tx: Tx,
    actor: Actor,
    ch: LoadedChannel,
    row: MessageRow,
    dto: ChatMessageDto,
    userIds: readonly string[],
  ): Promise<void> {
    await tx.chatMention.createMany({
      data: userIds.map((mentionedUserId) => ({
        organizationId: actor.organizationId,
        channelId: row.channelId,
        messageId: row.id,
        mentionedUserId,
        seq: row.seq,
      })),
      skipDuplicates: true,
    });
    const author = dto.author.displayName.slice(0, 80);
    const where = ch.project?.title ?? ch.row.name;
    const text = row.bodyText.slice(0, EXCERPT);
    const body = where ? `${where}: ${text}` : text;
    await this.notifications.notify(
      tx,
      {
        organizationId: actor.organizationId,
        ...(actor.correlationId ? { correlationId: actor.correlationId } : {}),
      },
      {
        eventType: 'chat.mention',
        recipients: [...userIds],
        title: { en: `${author} mentioned you in chat`, ar: `${author} ذكرك في الشات` },
        body: { en: body, ar: body },
        link: `/chat/${row.channelId}?m=${row.seq}`,
        resource: { type: 'chat_channel', id: row.channelId },
        data: { messageId: row.id },
        dedupKey: `chat:${row.id}:mention:${row.version}`,
      },
    );
  }

  /** Names and reply counts in one query each, whatever the page size. */
  private async toDtos(tx: Tx, rows: readonly MessageRow[]): Promise<ChatMessageDto[]> {
    if (rows.length === 0) return [];
    const organizationId = rows[0]!.organizationId;
    const users = await tx.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.authorUserId))] } },
      select: { id: true, displayName: true },
    });
    const names = new Map(users.map((u) => [u.id, u.displayName]));
    const roots = rows.filter((r) => r.parentId === null).map((r) => r.id);
    const threads = roots.length
      ? await tx.chatMessage.groupBy({
          by: ['parentId'],
          where: { organizationId, parentId: { in: roots }, deletedAt: null },
          _count: { _all: true },
          _max: { createdAt: true },
        })
      : [];
    const byParent = new Map(threads.map((t) => [t.parentId, t]));
    return rows.map((r) => ({
      id: r.id,
      channelId: r.channelId,
      seq: r.seq,
      changeNo: r.changeNo,
      parentId: r.parentId,
      clientId: r.clientId,
      author: { userId: r.authorUserId, displayName: names.get(r.authorUserId) ?? '' },
      body: r.deletedAt ? null : (r.body as unknown as RichDoc),
      text: r.deletedAt ? null : r.bodyText,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      editedAt: r.editedAt?.toISOString() ?? null,
      deletedAt: r.deletedAt?.toISOString() ?? null,
      replyCount: byParent.get(r.id)?._count._all ?? 0,
      lastReplyAt: byParent.get(r.id)?._max.createdAt?.toISOString() ?? null,
    }));
  }
}
