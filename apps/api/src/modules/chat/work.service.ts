import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Tx } from '@plan/database';
import { can, canReadProject, projectResource } from '@plan/permissions';
import {
  CHAT_EVENTS,
  CHAT_TASKS_MAX,
  type ChatMessageDto,
  type ChatTaskCardDto,
  type ChatTaskSourceDto,
  type CreateTaskFromChatInput,
} from '@plan/validation';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { TasksService } from '../tasks/index.js';
import { ChatAccess, assertStaff } from './chat.access.js';
import { messageDeleted, tooManyTasks } from './chat.errors.js';
import { ChatRealtime } from './chat.realtime.js';
import { toMessageDtos } from './message.dto.js';

const FINISHED = new Set(['completed', 'cancelled']);

/** Chat and work: tasks made from messages, and what a reader may see of a task that is named in one. */
@Injectable()
export class ChatWorkService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly access: ChatAccess,
    private readonly live: ChatRealtime,
    private readonly tasks: TasksService,
  ) {}

  private run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    assertStaff(actor);
    return withTenant(actor.organizationId, actor.userId, fn, { db: this.db });
  }

  /**
   * A normal task (same rules, numbering, notifications and audit as everywhere) and its link to the message, in one
   * transaction. An archived conversation stays as it is, so it gives no tasks.
   */
  async createTask(
    actor: Actor,
    messageId: string,
    input: CreateTaskFromChatInput,
  ): Promise<{ task: ChatTaskCardDto; message: ChatMessageDto }> {
    assertStaff(actor);
    const { projectId, ...fields } = input;
    let message: ChatMessageDto | undefined;
    const task = await this.tasks.create(actor, projectId, fields, {
      inTransaction: async (tx, taskId) => {
        const { row } = await this.access.loadMessage(tx, actor, messageId);
        await this.access.loadWritable(tx, actor, row.channelId);
        if (row.deletedAt) throw messageDeleted();
        const next = await this.access.touch(tx, row);
        // Counted under the channel lock `touch` holds, so the limit is exact.
        const made = await tx.chatTaskLink.count({
          where: { organizationId: actor.organizationId, messageId },
        });
        if (made >= CHAT_TASKS_MAX) throw tooManyTasks();
        await tx.chatTaskLink.create({
          data: {
            organizationId: actor.organizationId,
            channelId: row.channelId,
            messageId,
            taskId,
            createdByUserId: actor.userId,
          },
        });
        message = (await toMessageDtos(tx, [next]))[0]!;
      },
    });
    await this.live.message(actor.organizationId, CHAT_EVENTS.messageChanged, message!);
    const [card] = await this.cards(actor, [task.id]);
    return { task: card!, message: message! };
  }

  /** The tasks among `ids` the caller may read right now. Nothing is said about the others. */
  async cards(actor: Actor, ids: readonly string[]): Promise<ChatTaskCardDto[]> {
    return this.run(actor, async (tx) => {
      const organizationId = actor.organizationId;
      const rows = await tx.task.findMany({
        where: { organizationId, id: { in: [...ids] }, deletedAt: null },
        include: { assignees: { select: { membershipId: true } } },
      });
      const projects = await tx.project.findMany({
        where: { organizationId, id: { in: [...new Set(rows.map((r) => r.projectId))] } },
        include: { members: { where: { membershipId: actor.membershipId }, select: { id: true } } },
      });
      const readable = new Set(
        projects
          .filter(
            (p) =>
              canReadProject(actor.principal, p, p.members.length > 0) &&
              can(actor.principal, 'task.read', projectResource(p)),
          )
          .map((p) => p.id),
      );
      const shown = rows.filter((r) => readable.has(r.projectId));
      const people = await tx.membership.findMany({
        where: {
          organizationId,
          id: { in: [...new Set(shown.flatMap((r) => r.assignees.map((a) => a.membershipId)))] },
        },
        select: { id: true, userId: true, user: { select: { displayName: true } } },
      });
      const byMembership = new Map(
        people.map((p) => [p.id, { userId: p.userId, displayName: p.user.displayName }]),
      );
      const today = new Date().toISOString().slice(0, 10);
      const order = new Map(ids.map((id, i) => [id, i]));
      return shown
        .sort((a, b) => order.get(a.id)! - order.get(b.id)!)
        .map((r) => {
          const dueDate = r.dueDate?.toISOString().slice(0, 10) ?? null;
          return {
            id: r.id,
            projectId: r.projectId,
            code: r.code,
            title: r.title,
            status: r.status,
            priority: r.priority,
            dueDate,
            overdue: dueDate !== null && dueDate < today && !FINISHED.has(r.status),
            assignees: r.assignees.flatMap((a) => byMembership.get(a.membershipId) ?? []),
          };
        });
    });
  }

  /** The messages a task was made from. One in a conversation the caller cannot read is not mentioned. */
  async sources(actor: Actor, taskId: string): Promise<ChatTaskSourceDto[]> {
    return this.run(actor, async (tx) => {
      await this.tasks.loadTask(tx, actor, taskId);
      const links = await tx.chatTaskLink.findMany({
        where: { organizationId: actor.organizationId, taskId },
        orderBy: { createdAt: 'asc' },
        take: CHAT_TASKS_MAX,
      });
      const found: ChatTaskSourceDto[] = [];
      for (const l of links) {
        const loaded = await this.access.loadMessage(tx, actor, l.messageId).catch(() => null);
        if (!loaded || loaded.row.deletedAt) continue;
        const { row } = loaded;
        const author = await tx.user.findUnique({
          where: { id: row.authorUserId },
          select: { displayName: true },
        });
        found.push({
          messageId: row.id,
          channelId: row.channelId,
          seq: row.seq,
          text: row.bodyText.slice(0, 200) || null,
          author: { userId: row.authorUserId, displayName: author?.displayName ?? '' },
          createdAt: row.createdAt.toISOString(),
        });
      }
      return found;
    });
  }
}
