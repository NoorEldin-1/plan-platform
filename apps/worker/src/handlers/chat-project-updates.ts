import { randomUUID } from 'node:crypto';
import type { PrismaClient, Tx } from '@plan/database';
import { realtimeRooms, type RealtimePublisher } from '@plan/notifications';
import { CHAT_EVENTS, type ChatMessageDto, type ChatUpdateDto } from '@plan/validation';
import type { WorkerFeatureFlags } from '../feature-flags.js';
import type { Logger } from '../logger.js';
import type { OutboxRecord } from '../outbox/types.js';
import { inTenant } from '../tenant.js';
import type { EventHandler } from './registry.js';

export const CHAT_UPDATE_EVENTS = [
  'task.completed',
  'project.status_changed',
  'project.milestone_achieved',
] as const;

export interface ChatProjectUpdatesDeps {
  db: PrismaClient;
  flags: WorkerFeatureFlags;
  realtime: RealtimePublisher;
  logger?: Logger;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const uuid = (v: unknown): string | null => (typeof v === 'string' && UUID.test(v) ? v : null);

interface Update {
  projectId: string;
  info: ChatUpdateDto;
  /** What search finds; the app writes the sentence in the reader's language from `info`. */
  text: string;
}

async function describe(tx: Tx, event: OutboxRecord): Promise<Update | null> {
  const p = (event.payload ?? {}) as Record<string, unknown>;
  if (event.eventType === 'task.completed') {
    const taskId = uuid(p.taskId);
    const projectId = uuid(p.projectId);
    if (!taskId || !projectId) return null;
    const task = await tx.task.findFirst({
      where: { id: taskId, organizationId: event.organizationId, deletedAt: null },
      select: { code: true, title: true },
    });
    return task
      ? {
          projectId,
          info: { type: 'task_completed', taskId, code: task.code, title: task.title },
          text: `${task.code} ${task.title}`,
        }
      : null;
  }
  const projectId = uuid(event.resourceId);
  if (!projectId) return null;
  if (event.eventType === 'project.milestone_achieved') {
    const name = text(p.name);
    return name
      ? {
          projectId,
          info: { type: 'milestone_achieved', name, nameAr: text(p.nameAr) },
          text: name,
        }
      : null;
  }
  // An archived project's conversation is read-only, so its archiving is not written there.
  const status = text(p.to);
  return status && status !== 'archived'
    ? { projectId, info: { type: 'project_status', status }, text: status }
    : null;
}

/**
 * Tells the channel of a project what happened in it. The message carries the name of the person who did it and takes
 * the event's id as its `client_id`, which is unique per channel and author: an event delivered twice is posted once.
 * It takes a place in the conversation but does not count as unread, so a busy project does not light up every badge.
 * Nothing is posted while chat is off, before anybody opened the channel, or when its updates are switched off.
 */
export function createChatProjectUpdatesHandler(deps: ChatProjectUpdatesDeps): EventHandler {
  const { db, flags, realtime, logger } = deps;
  return {
    name: 'chat-project-updates',
    eventTypes: CHAT_UPDATE_EVENTS,
    async handle(event) {
      const org = event.organizationId;
      const membershipId = uuid(
        ((event.payload ?? {}) as Record<string, unknown>).actorMembershipId,
      );
      if (!membershipId || !(await flags.isEnabled(org, 'chat'))) return;

      const message = await inTenant(db, org, async (tx): Promise<ChatMessageDto | null> => {
        const update = await describe(tx, event);
        if (!update) return null;
        const [channel] = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "chat_channels"
           WHERE "organization_id" = ${org}::uuid AND "project_id" = ${update.projectId}::uuid
             AND "project_updates" AND "archived_at" IS NULL`;
        if (!channel) return null;
        const [author] = await tx.$queryRaw<{ user_id: string; display_name: string }[]>`
          SELECT m."user_id", u."display_name" FROM "memberships" m JOIN "users" u ON u."id" = m."user_id"
           WHERE m."organization_id" = ${org}::uuid AND m."id" = ${membershipId}::uuid`;
        if (!author) return null;
        // The channel row is locked from here to the commit. Two deliveries of one event at the same moment: the unique
        // key refuses the second, and its retry finds the message here and is done.
        const [at] = await tx.$queryRaw<
          { last_seq: number; root_count: number; last_change: number }[]
        >`
          UPDATE "chat_channels" SET "last_seq" = "last_seq" + 1, "last_change" = "last_change" + 1
           WHERE "organization_id" = ${org}::uuid AND "id" = ${channel.id}::uuid
             AND NOT EXISTS (SELECT 1 FROM "chat_messages" m
                              WHERE m."organization_id" = ${org}::uuid AND m."channel_id" = ${channel.id}::uuid
                                AND m."author_user_id" = ${author.user_id}::uuid AND m."client_id" = ${event.id}::uuid)
          RETURNING "last_seq", "root_count", "last_change"`;
        if (!at) return null;
        const id = randomUUID();
        const body = {
          type: 'doc' as const,
          content: [
            { type: 'paragraph' as const, content: [{ type: 'text' as const, text: update.text }] },
          ],
        };
        const [row] = await tx.$queryRaw<{ created_at: Date }[]>`
          INSERT INTO "chat_messages" ("id", "organization_id", "channel_id", "seq", "root_no", "change_no",
                                       "author_user_id", "client_id", "body", "body_text", "update_info")
          VALUES (${id}::uuid, ${org}::uuid, ${channel.id}::uuid, ${at.last_seq}, ${at.root_count}, ${at.last_change},
                  ${author.user_id}::uuid, ${event.id}::uuid, ${JSON.stringify(body)}::jsonb, ${update.text},
                  ${JSON.stringify(update.info)}::jsonb)
          RETURNING "created_at"`;
        return {
          id,
          channelId: channel.id,
          seq: at.last_seq,
          changeNo: at.last_change,
          parentId: null,
          clientId: event.id,
          author: { userId: author.user_id, displayName: author.display_name },
          body,
          text: update.text,
          version: 1,
          createdAt: row!.created_at.toISOString(),
          editedAt: null,
          deletedAt: null,
          replyCount: 0,
          lastReplyAt: null,
          replyUsers: [],
          reactions: [],
          attachments: [],
          pinned: null,
          taskIds: [],
          update: update.info,
        };
      });
      if (!message) return;
      try {
        await realtime.publish(
          realtimeRooms.resource(org, 'chat_channel', message.channelId),
          CHAT_EVENTS.message,
          message,
        );
      } catch (error) {
        // It is stored: whoever misses the push gets it with the next catch-up.
        logger?.warn('chat update push failed', { eventId: event.id, error: String(error) });
      }
    },
  };
}
