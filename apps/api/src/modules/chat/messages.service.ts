import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type Prisma, type PrismaClient, type Tx } from '@plan/database';
import {
  CHAT_EVENTS,
  CHAT_PUSH_REQUESTED,
  RichTextError,
  sanitizeRichText,
  type ChatChangesDto,
  type ChatMessageDto,
  type ChatMessagePageDto,
  type ChatMessagesQuery,
  type ChatPushRequest,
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
import { forbidden, staleVersion } from '../organizations/errors.js';
import { ChatAccess, assertStaff, type LoadedChannel } from './chat.access.js';
import { ChatChannelsService } from './channels.service.js';
import { ChatFiles } from './chat.files.js';
import {
  invalidFiles,
  invalidMessage,
  invalidParent,
  isDuplicate,
  messageDeleted,
  readOnlyChannel,
} from './chat.errors.js';
import { ChatRealtime } from './chat.realtime.js';
import { toMessageDtos, type MessageRow } from './message.dto.js';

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
    private readonly files: ChatFiles,
    private readonly live: ChatRealtime,
    private readonly notifications: NotificationsService,
  ) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    assertStaff(actor);
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /** `mayBeEmpty`: the message carries files, so it needs no text. */
  private sanitize(body: unknown, mayBeEmpty: boolean): SanitizedRichText {
    try {
      return sanitizeRichText(body);
    } catch (e) {
      if (mayBeEmpty && e instanceof RichTextError && e.code === 'EMPTY')
        return { doc: EMPTY_DOC, text: '', mentions: [] };
      if (e instanceof RichTextError) throw invalidMessage(e.code, e.message);
      throw e;
    }
  }

  // ---- reads -----------------------------------------------------------------------------------

  async page(actor: Actor, channelId: string, q: ChatMessagesQuery): Promise<ChatMessagePageDto> {
    return this.run(actor, async (tx) => {
      await this.access.load(tx, actor, channelId);
      if (q.around !== undefined) return this.around(tx, actor, channelId, q.around, q.limit);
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
      return { items: await toMessageDtos(tx, items), hasMore: rows.length > q.limit };
    });
  }

  /** Half a page on each side of a message; for a reply, of the message it answers. */
  private async around(
    tx: Tx,
    actor: Actor,
    channelId: string,
    seq: number,
    limit: number,
  ): Promise<ChatMessagePageDto> {
    const inChannel = { organizationId: actor.organizationId, channelId };
    const target = await tx.chatMessage.findFirst({
      where: { ...inChannel, seq },
      select: { id: true, parentId: true },
    });
    const parent = target?.parentId
      ? await tx.chatMessage.findFirst({
          where: { ...inChannel, id: target.parentId },
          select: { seq: true },
        })
      : null;
    const center = parent?.seq ?? seq;
    const half = Math.max(1, Math.floor(limit / 2));
    const older = await tx.chatMessage.findMany({
      where: { ...inChannel, parentId: null, seq: { lte: center } },
      orderBy: { seq: 'desc' },
      take: half + 1,
    });
    const newer = await tx.chatMessage.findMany({
      where: { ...inChannel, parentId: null, seq: { gt: center } },
      orderBy: { seq: 'asc' },
      take: half + 1,
    });
    return {
      items: await toMessageDtos(tx, [...older.slice(0, half).reverse(), ...newer.slice(0, half)]),
      hasMore: older.length > half,
      hasNewer: newer.length > half,
      focus: target,
    };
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
      return { items: await toMessageDtos(tx, rows), lastChange, reset: false };
    });
  }

  async replies(actor: Actor, id: string, q: ChatRepliesQuery): Promise<ChatMessagePageDto> {
    return this.run(actor, async (tx) => {
      await this.access.loadMessage(tx, actor, id);
      const rows = await tx.chatMessage.findMany({
        where: { organizationId: actor.organizationId, parentId: id, seq: { gt: q.after } },
        orderBy: { seq: 'asc' },
        take: q.limit + 1,
      });
      return {
        items: await toMessageDtos(tx, rows.slice(0, q.limit)),
        hasMore: rows.length > q.limit,
      };
    });
  }

  /** Earlier versions of an edited or deleted message: its author only. */
  async history(actor: Actor, id: string): Promise<ChatRevisionDto[]> {
    return this.run(actor, async (tx) => {
      const { row } = await this.access.loadMessage(tx, actor, id);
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
    const fileIds = [...new Set(input.fileIds)];
    const clean = this.sanitize(input.body, fileIds.length > 0);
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
        if (again) return { dto: (await toMessageDtos(tx, [again]))[0]!, fresh: false };
        if (input.parentId) await this.assertParent(tx, org, channelId, input.parentId);
        await this.files.assertAttachable(tx, actor, channelId, fileIds);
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
        if (fileIds.length)
          await tx.chatAttachment.createMany({
            data: fileIds.map((fileId, position) => ({
              organizationId: org,
              channelId,
              messageId: id,
              fileId,
              position,
            })),
          });
        const dto = (await toMessageDtos(tx, [row]))[0]!;
        if (mentioned.length) await this.mention(tx, actor, ch, row, dto, mentioned);
        const answered = input.parentId
          ? await this.notifyThread(tx, actor, ch, row, dto, mentioned)
          : [];
        await this.push(tx, actor, ch, row, dto, mentioned, answered);
        return { dto, fresh: true };
      });
      if (fresh) await this.live.message(org, CHAT_EVENTS.message, dto);
      return dto;
    } catch (e) {
      // The same message arrived twice at the same moment: both requests get the one that was stored.
      if (isDuplicate(e)) {
        const stored = await this.run(actor, async (tx) => {
          const row = await sent(tx);
          return row ? (await toMessageDtos(tx, [row]))[0]! : null;
        });
        if (stored) return stored;
        // Not this message: one of its files went into another one at the same moment.
        if (fileIds.length) throw invalidFiles();
      }
      throw e;
    }
  }

  async update(actor: Actor, id: string, input: UpdateChatMessageInput): Promise<ChatMessageDto> {
    const dto = await this.run(actor, async (tx) => {
      const { row, ch } = await this.access.loadMessage(tx, actor, id);
      const files = await tx.chatAttachment.count({
        where: { organizationId: actor.organizationId, messageId: id },
      });
      const clean = this.sanitize(input.body, files > 0);
      if (row.authorUserId !== actor.userId) throw forbidden('Only the author can edit a message');
      if (row.deletedAt) throw messageDeleted();
      if (row.updateInfo) throw forbidden('A project update cannot be edited');
      if (ch.readOnly) throw readOnlyChannel();
      if (input.expectedVersion !== undefined && input.expectedVersion !== row.version)
        throw staleVersion('Message');
      const updated = await this.change(tx, actor, row, {
        body: clean.doc as unknown as Prisma.InputJsonValue,
        bodyText: clean.text,
        editedAt: new Date(),
      });
      const next = (await toMessageDtos(tx, [updated]))[0]!;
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
      const { row, ch } = await this.access.loadMessage(tx, actor, id);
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
        pinnedAt: null,
        pinnedByUserId: null,
      });
      return (await toMessageDtos(tx, [updated]))[0]!;
    });
    await this.live.message(actor.organizationId, CHAT_EVENTS.messageChanged, dto);
  }

  /** Moves the reading position forward (never back) and tells the person's other devices. */
  async markRead(actor: Actor, channelId: string, seq: number): Promise<{ unread: number }> {
    const { unread, position } = await this.run(actor, async (tx) => {
      const { row } = await this.access.load(tx, actor, channelId);
      const upTo = Math.min(seq, row.lastSeq);
      // Read to the end: also what the retention removed since.
      const all = upTo === row.lastSeq;
      const at =
        upTo && !all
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
                ${all ? row.rootCount : (at?.rootNo ?? 0)})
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
    const changeNo = await this.access.nextChange(tx, row.channelId);
    const changed = await tx.chatMessage.updateMany({
      where: {
        id: row.id,
        organizationId: actor.organizationId,
        version: row.version,
        deletedAt: null,
      },
      data: { ...data, version: row.version + 1, changeNo },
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
    await this.tell(tx, actor, ch, row, dto, {
      eventType: 'chat.mention',
      recipients: userIds,
      title: { en: `${author} mentioned you in chat`, ar: `${author} ذكرك في الشات` },
      dedupKey: `chat:${row.id}:mention:${row.version}`,
    });
  }

  /** The author of the message and those who answered it hear about a new reply, unless they muted the conversation. */
  private async notifyThread(
    tx: Tx,
    actor: Actor,
    ch: LoadedChannel,
    row: MessageRow,
    dto: ChatMessageDto,
    alreadyTold: readonly string[],
  ): Promise<string[]> {
    const people = await tx.$queryRaw<{ user_id: string }[]>`
      SELECT DISTINCT m."author_user_id" AS "user_id" FROM "chat_messages" m
       WHERE m."organization_id" = ${actor.organizationId}::uuid
         AND (m."id" = ${row.parentId}::uuid OR (m."parent_id" = ${row.parentId}::uuid AND m."deleted_at" IS NULL))
         AND m."author_user_id" <> ${actor.userId}::uuid
         AND NOT EXISTS (SELECT 1 FROM "chat_channel_members" cm
                          WHERE cm."organization_id" = m."organization_id" AND cm."channel_id" = m."channel_id"
                            AND cm."user_id" = m."author_user_id" AND cm."muted")
       LIMIT 200`;
    const others = people.map((p) => p.user_id).filter((u) => !alreadyTold.includes(u));
    if (others.length === 0) return [];
    const recipients = await this.channels.eligible(tx, actor.organizationId, ch, others);
    if (recipients.length === 0) return [];
    const author = dto.author.displayName.slice(0, 80);
    await this.tell(tx, actor, ch, row, dto, {
      eventType: 'chat.thread_reply',
      recipients,
      title: { en: `${author} replied in a thread`, ar: `${author} رد في محادثة فرعية` },
      dedupKey: `chat:${row.id}:reply`,
    });
    return recipients;
  }

  /**
   * Asks the worker to show the message on the devices of the people it is for: those mentioned, those in the thread,
   * and everybody else in a direct conversation who did not mute it. Written only when one of them turned that on.
   */
  private async push(
    tx: Tx,
    actor: Actor,
    ch: LoadedChannel,
    row: MessageRow,
    dto: ChatMessageDto,
    mentioned: readonly string[],
    answered: readonly string[],
  ): Promise<void> {
    const direct = ch.kind === 'dm' || ch.kind === 'group';
    const told = [...mentioned, ...answered];
    if (!direct && told.length === 0) return;
    const people = await tx.$queryRaw<{ user_id: string; locale: string }[]>`
      SELECT DISTINCT s."user_id", u."locale" FROM "push_subscriptions" s JOIN "users" u ON u."id" = s."user_id"
       WHERE s."organization_id" = ${actor.organizationId}::uuid AND s."user_id" <> ${actor.userId}::uuid
         AND (s."user_id" = ANY(${told}::uuid[])
              OR (${direct} AND EXISTS (
                    SELECT 1 FROM "chat_channel_members" cm
                     WHERE cm."organization_id" = s."organization_id" AND cm."channel_id" = ${row.channelId}::uuid
                       AND cm."user_id" = s."user_id" AND cm."joined" AND NOT cm."muted")))
       LIMIT 500`;
    if (people.length === 0) return;
    const payload: ChatPushRequest = {
      channelId: row.channelId,
      seq: row.seq,
      author: dto.author.displayName.slice(0, 80),
      where: (ch.project?.title ?? ch.row.name)?.slice(0, 80) || null,
      recipients: people.map((p) => ({
        userId: p.user_id,
        locale: p.locale === 'ar' ? 'ar' : 'en',
        kind: mentioned.includes(p.user_id)
          ? 'mention'
          : answered.includes(p.user_id)
            ? 'thread'
            : 'direct',
      })),
    };
    await tx.outboxEvent.create({
      data: {
        organizationId: actor.organizationId,
        eventType: CHAT_PUSH_REQUESTED,
        resourceId: row.channelId,
        payload,
        correlationId: actor.correlationId ?? null,
      },
    });
  }

  private async tell(
    tx: Tx,
    actor: Actor,
    ch: LoadedChannel,
    row: MessageRow,
    dto: ChatMessageDto,
    n: {
      eventType: 'chat.mention' | 'chat.thread_reply';
      recipients: readonly string[];
      title: { en: string; ar: string };
      dedupKey: string;
    },
  ): Promise<void> {
    const where = ch.project?.title ?? ch.row.name;
    const text = row.bodyText.slice(0, EXCERPT) || (dto.attachments[0]?.name ?? '');
    const body = where ? `${where}: ${text}` : text;
    await this.notifications.notify(
      tx,
      {
        organizationId: actor.organizationId,
        ...(actor.correlationId ? { correlationId: actor.correlationId } : {}),
      },
      {
        eventType: n.eventType,
        recipients: [...n.recipients],
        title: n.title,
        body: { en: body, ar: body },
        link: `/chat/${row.channelId}?m=${row.seq}`,
        resource: { type: 'chat_channel', id: row.channelId },
        data: { messageId: row.id },
        dedupKey: n.dedupKey,
      },
    );
  }
}
