import type { Prisma, Tx } from '@plan/database';
import type {
  ChatAttachmentDto,
  ChatMessageDto,
  ChatPersonDto,
  ChatReactionDto,
  ChatUpdateDto,
  RichDoc,
} from '@plan/validation';

export type MessageRow = Prisma.ChatMessageGetPayload<object>;

/** `uploaded` waits for its malware scan; everything that is neither that nor clean was refused. */
export const attachmentStatus = (status: string): ChatAttachmentDto['status'] =>
  status === 'clean' ? 'ready' : status === 'uploaded' ? 'scanning' : 'blocked';

interface FileRow {
  message_id: string;
  id: string;
  file_name: string;
  mime: string;
  size: number;
  status: string;
}

/** Names, threads, reactions and files in one query each, whatever the page size. */
export async function toMessageDtos(
  tx: Tx,
  rows: readonly MessageRow[],
): Promise<ChatMessageDto[]> {
  if (rows.length === 0) return [];
  const organizationId = rows[0]!.organizationId;
  const roots = rows.filter((r) => r.parentId === null).map((r) => r.id);
  const threads = roots.length
    ? await tx.$queryRaw<{ parent_id: string; count: number; last_at: Date; users: string[] }[]>`
        SELECT "parent_id", count(*)::int AS "count", max("created_at") AS "last_at",
               (array_agg(DISTINCT "author_user_id"::text))[1:3] AS "users"
          FROM "chat_messages"
         WHERE "organization_id" = ${organizationId}::uuid AND "parent_id" = ANY(${roots}::uuid[])
           AND "deleted_at" IS NULL
         GROUP BY "parent_id"`
    : [];
  const byParent = new Map(threads.map((t) => [t.parent_id, t]));

  const people = [
    ...rows.flatMap((r) => [r.authorUserId, ...(r.pinnedByUserId ? [r.pinnedByUserId] : [])]),
    ...threads.flatMap((t) => t.users),
  ];
  const users = await tx.user.findMany({
    where: { id: { in: [...new Set(people)] } },
    select: { id: true, displayName: true },
  });
  const names = new Map(users.map((u) => [u.id, u.displayName]));
  const person = (userId: string): ChatPersonDto => ({
    userId,
    displayName: names.get(userId) ?? '',
  });

  const shown = rows.filter((r) => !r.deletedAt).map((r) => r.id);
  const reactions = new Map<string, ChatReactionDto[]>();
  const attachments = new Map<string, ChatAttachmentDto[]>();
  const tasks = new Map<string, string[]>();
  if (shown.length) {
    const reacted = await tx.$queryRaw<
      { message_id: string; emoji: string; user_id: string; display_name: string }[]
    >`
      SELECT r."message_id", r."emoji", r."user_id", u."display_name"
        FROM "chat_reactions" r JOIN "users" u ON u."id" = r."user_id"
       WHERE r."organization_id" = ${organizationId}::uuid AND r."message_id" = ANY(${shown}::uuid[])
       ORDER BY r."created_at", r."id"`;
    for (const r of reacted) {
      const list = reactions.get(r.message_id) ?? [];
      reactions.set(r.message_id, list);
      let one = list.find((x) => x.emoji === r.emoji);
      if (!one) list.push((one = { emoji: r.emoji, users: [] }));
      one.users.push({ userId: r.user_id, displayName: r.display_name });
    }
    const files = await tx.$queryRaw<FileRow[]>`
      SELECT a."message_id", f."id", f."file_name", COALESCE(f."detected_mime", f."declared_mime") AS "mime",
             f."size_bytes"::float8 AS "size", f."status"::text AS "status"
        FROM "chat_attachments" a
        JOIN "files" f ON f."organization_id" = a."organization_id" AND f."id" = a."file_id"
       WHERE a."organization_id" = ${organizationId}::uuid AND a."message_id" = ANY(${shown}::uuid[])
       ORDER BY a."message_id", a."position"`;
    for (const f of files) {
      const list = attachments.get(f.message_id) ?? [];
      attachments.set(f.message_id, list);
      list.push({
        id: f.id,
        name: f.file_name,
        mimeType: f.mime,
        sizeBytes: f.size,
        status: attachmentStatus(f.status),
      });
    }
    const links = await tx.chatTaskLink.findMany({
      where: { organizationId, messageId: { in: shown } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { messageId: true, taskId: true },
    });
    for (const l of links) tasks.set(l.messageId, [...(tasks.get(l.messageId) ?? []), l.taskId]);
  }

  return rows.map((r) => ({
    id: r.id,
    channelId: r.channelId,
    seq: r.seq,
    changeNo: r.changeNo,
    parentId: r.parentId,
    clientId: r.clientId,
    author: person(r.authorUserId),
    body: r.deletedAt ? null : (r.body as unknown as RichDoc),
    text: r.deletedAt ? null : r.bodyText,
    version: r.version,
    createdAt: r.createdAt.toISOString(),
    editedAt: r.editedAt?.toISOString() ?? null,
    deletedAt: r.deletedAt?.toISOString() ?? null,
    replyCount: byParent.get(r.id)?.count ?? 0,
    lastReplyAt: byParent.get(r.id)?.last_at.toISOString() ?? null,
    replyUsers: (byParent.get(r.id)?.users ?? []).map(person),
    reactions: reactions.get(r.id) ?? [],
    attachments: attachments.get(r.id) ?? [],
    pinned:
      r.pinnedAt && r.pinnedByUserId
        ? { at: r.pinnedAt.toISOString(), by: person(r.pinnedByUserId) }
        : null,
    taskIds: tasks.get(r.id) ?? [],
    update: r.deletedAt ? null : (r.updateInfo as unknown as ChatUpdateDto | null),
  }));
}
