import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withTenant, type PrismaClient, type Tx } from '@plan/database';
import { canLeadProject, canReadProject } from '@plan/permissions';
import type {
  AddChatMembersInput,
  BrowseChatChannelsQuery,
  ChatChannelDto,
  ChatMemberDto,
  ChatPeopleQuery,
  ChatPersonDto,
  CreateChatChannelInput,
  OpenChatConversationInput,
  UpdateChatChannelInput,
} from '@plan/validation';
import { DB } from '../../database/database.module.js';
import { principalsFor } from '../comments/mention-eligibility.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { forbidden, notFound, staleVersion } from '../organizations/errors.js';
import { isUniqueViolation } from '../projects/projects.errors.js';
import { ChatAccess, assertStaff, type LoadedChannel } from './chat.access.js';
import {
  fixedChannel,
  invalidPeople,
  lastAdmin,
  nameTaken,
  readOnlyChannel,
} from './chat.errors.js';
import { ensureChannels, listChannels } from './chat.list.js';
import { ChatRealtime } from './chat.realtime.js';

@Injectable()
export class ChatChannelsService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly access: ChatAccess,
    private readonly live: ChatRealtime,
  ) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    assertStaff(actor);
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  private async one(tx: Tx, actor: Actor, id: string): Promise<ChatChannelDto> {
    const [dto] = await listChannels(tx, actor, id);
    if (!dto) throw notFound('Conversation');
    return dto;
  }

  async list(actor: Actor): Promise<ChatChannelDto[]> {
    return this.run(actor, async (tx) => {
      await ensureChannels(tx, actor);
      return listChannels(tx, actor);
    });
  }

  async get(actor: Actor, id: string): Promise<ChatChannelDto> {
    return this.run(actor, async (tx) => {
      const loaded = await this.access.load(tx, actor, id);
      const dto = await this.one(tx, actor, id);
      // An organization owner may open a project's channel without being in the project.
      return loaded.project
        ? {
            ...dto,
            name: loaded.project.title,
            archived: loaded.readOnly,
            capabilities: { ...dto.capabilities, post: !loaded.readOnly },
          }
        : dto;
    });
  }

  /** Open channels that can be joined. */
  async browse(actor: Actor, query: BrowseChatChannelsQuery): Promise<ChatChannelDto[]> {
    return this.run(actor, async (tx) => {
      const rows = await tx.chatChannel.findMany({
        where: {
          organizationId: actor.organizationId,
          kind: 'channel',
          visibility: 'public',
          archivedAt: null,
          ...(query.q ? { name: { contains: query.q, mode: 'insensitive' as const } } : {}),
        },
        orderBy: { name: 'asc' },
        take: query.limit,
      });
      if (rows.length === 0) return [];
      const joined = new Set(
        (
          await tx.chatChannelMember.findMany({
            where: {
              organizationId: actor.organizationId,
              userId: actor.userId,
              joined: true,
              channelId: { in: rows.map((r) => r.id) },
            },
            select: { channelId: true },
          })
        ).map((m) => m.channelId),
      );
      return rows.map((r) => ({
        id: r.id,
        kind: 'channel',
        visibility: 'public',
        name: r.name,
        topic: r.topic,
        projectId: null,
        people: [],
        joined: joined.has(r.id),
        muted: false,
        archived: false,
        lastSeq: r.lastSeq,
        lastChange: r.lastChange,
        lastReadSeq: r.lastSeq,
        unread: 0,
        mentions: 0,
        lastMessageAt: r.lastMessageAt?.toISOString() ?? null,
        version: r.version,
        projectUpdates: false,
        capabilities: {
          post: true,
          manage: false,
          leave: joined.has(r.id),
          projectUpdates: false,
        },
      }));
    });
  }

  async create(actor: Actor, input: CreateChatChannelInput): Promise<ChatChannelDto> {
    const others = input.userIds.filter((u) => u !== actor.userId);
    try {
      const dto = await this.run(actor, async (tx) => {
        await this.assertStaffMembers(tx, actor, others);
        const row = await tx.chatChannel.create({
          data: {
            organizationId: actor.organizationId,
            kind: 'channel',
            visibility: input.visibility,
            name: input.name,
            topic: input.topic || null,
            createdByUserId: actor.userId,
          },
        });
        await tx.chatChannelMember.createMany({
          data: [actor.userId, ...new Set(others)].map((userId) => ({
            organizationId: actor.organizationId,
            channelId: row.id,
            userId,
            role: userId === actor.userId ? 'admin' : 'member',
          })),
        });
        await this.audit(tx, actor, 'chat.channel.create', row.id, {
          visibility: input.visibility,
          members: new Set(others).size + 1,
        });
        return this.one(tx, actor, row.id);
      });
      await this.live.channelsChanged(actor.organizationId, [actor.userId, ...others]);
      return dto;
    } catch (e) {
      if (isUniqueViolation(e)) throw nameTaken();
      throw e;
    }
  }

  /** Opens the direct message or group with exactly these people; the same people always get the same one. */
  async open(actor: Actor, input: OpenChatConversationInput): Promise<ChatChannelDto> {
    const others = [...new Set(input.userIds.map((u) => u.toLowerCase()))].filter(
      (u) => u !== actor.userId,
    );
    if (others.length === 0) throw invalidPeople();
    const everyone = [actor.userId, ...others];
    const dmKey = [...everyone].sort().join(':');
    const find = (): Promise<ChatChannelDto | null> =>
      this.run(actor, async (tx) => {
        const row = await tx.chatChannel.findFirst({
          where: { organizationId: actor.organizationId, dmKey },
          select: { id: true },
        });
        return row ? this.one(tx, actor, row.id) : null;
      });
    const existing = await find();
    if (existing) return existing;
    try {
      const dto = await this.run(actor, async (tx) => {
        await this.assertStaffMembers(tx, actor, others);
        const row = await tx.chatChannel.create({
          data: {
            organizationId: actor.organizationId,
            kind: others.length === 1 ? 'dm' : 'group',
            visibility: 'private',
            dmKey,
            createdByUserId: actor.userId,
          },
        });
        await tx.chatChannelMember.createMany({
          data: everyone.map((userId) => ({
            organizationId: actor.organizationId,
            channelId: row.id,
            userId,
          })),
        });
        return this.one(tx, actor, row.id);
      });
      await this.live.channelsChanged(actor.organizationId, everyone);
      return dto;
    } catch (e) {
      // Both people opened it at the same moment: the first one wins, the second gets it.
      const winner = isUniqueViolation(e) ? await find() : null;
      if (winner) return winner;
      throw e;
    }
  }

  async update(actor: Actor, id: string, input: UpdateChatChannelInput): Promise<ChatChannelDto> {
    try {
      const { dto, back } = await this.run(actor, async (tx) => {
        const ch = await this.managed(tx, actor, id);
        // An archived channel can only be brought back.
        if (ch.readOnly && input.archived !== false) throw readOnlyChannel();
        const changed = await tx.chatChannel.updateMany({
          where: { id, organizationId: actor.organizationId, version: input.expectedVersion },
          data: {
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.topic !== undefined ? { topic: input.topic || null } : {}),
            ...(input.archived !== undefined
              ? { archivedAt: input.archived ? new Date() : null }
              : {}),
            version: input.expectedVersion + 1,
          },
        });
        if (changed.count !== 1) throw staleVersion('Channel');
        await this.audit(tx, actor, 'chat.channel.update', id, {
          fields: Object.keys(input).filter((k) => k !== 'expectedVersion'),
          ...(input.archived !== undefined ? { archived: input.archived } : {}),
        });
        // An archived channel is not in anybody's list, so nobody listens to it any more: tell its members themselves.
        const back =
          input.archived === false
            ? await tx.chatChannelMember.findMany({
                where: { organizationId: actor.organizationId, channelId: id, joined: true },
                select: { userId: true },
              })
            : [];
        return { dto: await this.one(tx, actor, id), back };
      });
      await this.live.channelChanged(actor.organizationId, id);
      await this.live.channelsChanged(
        actor.organizationId,
        back.map((m) => m.userId),
      );
      return dto;
    } catch (e) {
      if (isUniqueViolation(e)) throw nameTaken();
      throw e;
    }
  }

  async join(actor: Actor, id: string): Promise<ChatChannelDto> {
    const dto = await this.run(actor, async (tx) => {
      const ch = await this.access.loadWritable(tx, actor, id);
      if (ch.kind !== 'channel') throw fixedChannel();
      if (!ch.me?.joined) await this.addRows(tx, actor.organizationId, ch, [actor.userId]);
      return this.one(tx, actor, id);
    });
    await this.live.channelsChanged(actor.organizationId, [actor.userId]);
    return dto;
  }

  async leave(actor: Actor, id: string): Promise<void> {
    await this.run(actor, async (tx) => {
      const ch = await this.access.load(tx, actor, id);
      if (ch.kind !== 'channel') throw fixedChannel();
      if (ch.me?.joined) await this.removeRow(tx, actor.organizationId, ch, actor.userId);
    });
    this.live.evict(actor.organizationId, actor.userId, id);
    await this.live.channelsChanged(actor.organizationId, [actor.userId]);
  }

  /** Whether what happens in the project is posted in its channel. For whoever runs the project. */
  async setProjectUpdates(actor: Actor, id: string, on: boolean): Promise<ChatChannelDto> {
    const dto = await this.run(actor, async (tx) => {
      const { row, project } = await this.access.loadWritable(tx, actor, id);
      if (!project) throw fixedChannel();
      if (!canLeadProject(actor.principal, 'project.update', project)) throw forbidden();
      if (row.projectUpdates !== on) {
        await tx.chatChannel.update({ where: { id }, data: { projectUpdates: on } });
        await this.audit(tx, actor, 'chat.channel.update', id, { projectUpdates: on });
      }
      return this.one(tx, actor, id);
    });
    await this.live.channelChanged(actor.organizationId, id);
    return dto;
  }

  /** Only for the caller, in every kind of conversation. Their other tabs and devices follow. */
  async mute(actor: Actor, id: string, muted: boolean): Promise<ChatChannelDto> {
    await this.run(actor, async (tx) => {
      const { row } = await this.access.load(tx, actor, id);
      await tx.$executeRaw`
        INSERT INTO "chat_channel_members"
          ("organization_id", "channel_id", "user_id", "joined", "last_read_seq", "read_root_no", "muted")
        VALUES (${actor.organizationId}::uuid, ${id}::uuid, ${actor.userId}::uuid, false, ${row.lastSeq},
                ${row.rootCount}, ${muted})
        ON CONFLICT ("organization_id", "channel_id", "user_id") DO UPDATE SET "muted" = EXCLUDED."muted"`;
    });
    await this.live.channelsChanged(actor.organizationId, [actor.userId]);
    return this.get(actor, id);
  }

  /** The people in a conversation. A project's channel shows the people of the project. */
  async members(actor: Actor, id: string): Promise<ChatMemberDto[]> {
    return this.run(actor, async (tx) => {
      const ch = await this.access.load(tx, actor, id);
      if (ch.kind === 'org' || ch.kind === 'project')
        return (await this.readers(tx, actor, ch, '', 500)).map((p) => ({ ...p, role: 'member' }));
      return tx.$queryRaw<ChatMemberDto[]>`
        SELECT m."user_id" AS "userId", ms."id" AS "membershipId", u."display_name" AS "displayName", m."role"
          FROM "chat_channel_members" m JOIN "users" u ON u."id" = m."user_id"
          JOIN "memberships" ms ON ms."organization_id" = m."organization_id" AND ms."user_id" = m."user_id"
         WHERE m."organization_id" = ${actor.organizationId}::uuid AND m."channel_id" = ${id}::uuid AND m."joined"
         ORDER BY u."display_name" LIMIT 500`;
    });
  }

  async addMembers(actor: Actor, id: string, input: AddChatMembersInput): Promise<ChatMemberDto[]> {
    await this.run(actor, async (tx) => {
      const ch = await this.access.loadWritable(tx, actor, id);
      if (ch.kind !== 'channel') throw fixedChannel();
      // Anybody in an open channel may bring people in; a private one is opened by those who manage it.
      if (!ch.me?.joined || (ch.row.visibility === 'private' && !ch.canManage)) throw forbidden();
      await this.assertStaffMembers(tx, actor, input.userIds);
      await this.addRows(tx, actor.organizationId, ch, input.userIds);
      await this.audit(tx, actor, 'chat.member.add', id, { userIds: input.userIds });
    });
    await this.live.channelsChanged(actor.organizationId, input.userIds);
    return this.members(actor, id);
  }

  async removeMember(actor: Actor, id: string, userId: string): Promise<void> {
    if (userId === actor.userId) return this.leave(actor, id);
    await this.run(actor, async (tx) => {
      const ch = await this.managed(tx, actor, id);
      await this.removeRow(tx, actor.organizationId, ch, userId);
      await this.audit(tx, actor, 'chat.member.remove', id, { userId });
    });
    this.live.evict(actor.organizationId, userId, id);
    await this.live.channelsChanged(actor.organizationId, [userId]);
  }

  /** People to write to, or (with `channelId`) people who can read that conversation: the @ picker. */
  async people(actor: Actor, query: ChatPeopleQuery): Promise<ChatPersonDto[]> {
    return this.run(actor, async (tx) => {
      const ch = query.channelId ? await this.access.load(tx, actor, query.channelId) : null;
      const found = await this.readers(tx, actor, ch, query.q, 30);
      return found.filter((p) => p.userId !== actor.userId).slice(0, 20);
    });
  }

  /** Of `userIds`, the active staff who can read the conversation now. */
  async eligible(
    tx: Tx,
    organizationId: string,
    ch: LoadedChannel,
    userIds: readonly string[],
  ): Promise<string[]> {
    const access = await principalsFor(tx, organizationId, userIds);
    const staff = [...access.values()].filter((a) => a.principal.membershipType === 'internal');
    if (staff.length === 0) return [];
    if (ch.project) {
      const inProject = new Set(
        (
          await tx.projectMember.findMany({
            where: {
              organizationId,
              projectId: ch.project.id,
              membershipId: { in: staff.map((a) => a.membershipId) },
            },
            select: { membershipId: true },
          })
        ).map((m) => m.membershipId),
      );
      return staff
        .filter((a) => canReadProject(a.principal, ch.project!, inProject.has(a.membershipId)))
        .map((a) => a.userId);
    }
    if (ch.row.visibility === 'public') return staff.map((a) => a.userId);
    const joined = await tx.chatChannelMember.findMany({
      where: {
        organizationId,
        channelId: ch.row.id,
        joined: true,
        userId: { in: staff.map((a) => a.userId) },
      },
      select: { userId: true },
    });
    return joined.map((m) => m.userId);
  }

  // ---- internals -------------------------------------------------------------------------------

  private async readers(
    tx: Tx,
    actor: Actor,
    ch: LoadedChannel | null,
    q: string,
    limit: number,
  ): Promise<Omit<ChatMemberDto, 'role'>[]> {
    const org = actor.organizationId;
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const scope = !ch
      ? Prisma.empty
      : ch.project
        ? Prisma.sql`AND (m."id" = ${ch.project.ownerMembershipId}::uuid OR EXISTS (
            SELECT 1 FROM "project_members" pm WHERE pm."organization_id" = m."organization_id"
               AND pm."project_id" = ${ch.project.id}::uuid AND pm."membership_id" = m."id"))`
        : ch.row.visibility === 'private'
          ? Prisma.sql`AND EXISTS (SELECT 1 FROM "chat_channel_members" cm
              WHERE cm."organization_id" = m."organization_id" AND cm."channel_id" = ${ch.row.id}::uuid
                AND cm."user_id" = m."user_id" AND cm."joined")`
          : Prisma.empty;
    const rows = await tx.$queryRaw<Omit<ChatMemberDto, 'role'>[]>(Prisma.sql`
      SELECT m."user_id" AS "userId", m."id" AS "membershipId", u."display_name" AS "displayName"
        FROM "memberships" m JOIN "users" u ON u."id" = m."user_id"
       WHERE m."organization_id" = ${org}::uuid AND m."status" = 'active'
         AND (${q} = '' OR u."display_name" ILIKE ${like}) ${scope}
       ORDER BY u."display_name" LIMIT ${limit}`);
    const access = await principalsFor(
      tx,
      org,
      rows.map((r) => r.userId),
    );
    return rows.filter((r) => access.get(r.userId)?.principal.membershipType === 'internal');
  }

  private async managed(tx: Tx, actor: Actor, id: string): Promise<LoadedChannel> {
    const ch = await this.access.load(tx, actor, id);
    if (ch.kind !== 'channel') throw fixedChannel();
    if (!ch.canManage) throw forbidden();
    return ch;
  }

  private async assertStaffMembers(
    tx: Tx,
    actor: Actor,
    userIds: readonly string[],
  ): Promise<void> {
    const wanted = new Set(userIds);
    const access = await principalsFor(tx, actor.organizationId, [...wanted]);
    for (const id of wanted)
      if (access.get(id)?.principal.membershipType !== 'internal') throw invalidPeople();
  }

  /** Joins people; their reading position starts at the newest message. */
  private async addRows(
    tx: Tx,
    organizationId: string,
    ch: LoadedChannel,
    userIds: readonly string[],
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO "chat_channel_members"
        ("organization_id", "channel_id", "user_id", "last_read_seq", "read_root_no")
      SELECT ${organizationId}::uuid, ${ch.row.id}::uuid, u, ${ch.row.lastSeq}, ${ch.row.rootCount}
        FROM unnest(${[...new Set(userIds)]}::uuid[]) AS u
      ON CONFLICT ("organization_id", "channel_id", "user_id") DO UPDATE
        SET "role" = CASE WHEN "chat_channel_members"."joined" THEN "chat_channel_members"."role" ELSE 'member' END,
            "last_read_seq" = CASE WHEN "chat_channel_members"."joined"
              THEN "chat_channel_members"."last_read_seq" ELSE EXCLUDED."last_read_seq" END,
            "read_root_no" = CASE WHEN "chat_channel_members"."joined"
              THEN "chat_channel_members"."read_root_no" ELSE EXCLUDED."read_root_no" END,
            "joined" = true`;
  }

  private async removeRow(
    tx: Tx,
    organizationId: string,
    ch: LoadedChannel,
    userId: string,
  ): Promise<void> {
    // The channel row serializes two managers leaving at once.
    await tx.$queryRaw`SELECT 1 FROM "chat_channels" WHERE "id" = ${ch.row.id}::uuid FOR UPDATE`;
    const members = await tx.chatChannelMember.findMany({
      where: { organizationId, channelId: ch.row.id, joined: true },
      select: { userId: true, role: true },
    });
    const target = members.find((m) => m.userId === userId);
    if (!target) throw notFound('Member');
    const otherAdmin = members.some((m) => m.userId !== userId && m.role === 'admin');
    if (
      ch.row.visibility === 'private' &&
      !otherAdmin &&
      members.length > 1 &&
      target.role === 'admin'
    )
      throw lastAdmin();
    await tx.chatChannelMember.updateMany({
      where: { organizationId, channelId: ch.row.id, userId },
      data: { joined: false, role: 'member' },
    });
  }

  private audit(
    tx: Tx,
    actor: Actor,
    operation: string,
    id: string,
    summary: Prisma.InputJsonObject,
  ): Promise<void> {
    return recordChange(tx, actor, {
      operation,
      resourceType: 'chat_channel',
      resourceId: id,
      summary,
    });
  }
}
