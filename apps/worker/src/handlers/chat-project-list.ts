import type { PrismaClient } from '@plan/database';
import { realtimeRooms, type RealtimePublisher } from '@plan/notifications';
import { CHAT_EVENTS } from '@plan/validation';
import type { WorkerFeatureFlags } from '../feature-flags.js';
import type { Logger } from '../logger.js';
import { inTenant } from '../tenant.js';
import type { EventHandler } from './registry.js';

/** What changes who sees the conversation of a project, its name, or whether it can be written in. */
export const CHAT_PROJECT_LIST_EVENTS = [
  'project.created',
  'project.updated',
  'project.member_added',
  'project.status_changed',
  'project.deleted',
] as const;

export interface ChatProjectListDeps {
  db: PrismaClient;
  flags: WorkerFeatureFlags;
  realtime: RealtimePublisher;
  logger?: Logger;
}

/**
 * Tells the people of a project to load their list of conversations again. The push carries nothing: what they may
 * see is decided when they ask. (Somebody who is removed from a project is told by the API, at once.)
 */
export function createChatProjectListHandler(deps: ChatProjectListDeps): EventHandler {
  const { db, flags, realtime, logger } = deps;
  return {
    name: 'chat-project-list',
    eventTypes: CHAT_PROJECT_LIST_EVENTS,
    async handle(event) {
      const org = event.organizationId;
      if (!event.resourceId || !(await flags.isEnabled(org, 'chat'))) return;
      const people = await inTenant(
        db,
        org,
        (tx) => tx.$queryRaw<{ user_id: string }[]>`
          SELECT m."user_id" FROM "projects" p
            JOIN "memberships" m ON m."organization_id" = p."organization_id" AND m."status" = 'active'
             AND (m."id" = p."owner_membership_id"
               OR EXISTS (SELECT 1 FROM "project_members" pm
                           WHERE pm."organization_id" = p."organization_id" AND pm."project_id" = p."id"
                             AND pm."membership_id" = m."id"))
           WHERE p."organization_id" = ${org}::uuid AND p."id" = ${event.resourceId}::uuid`,
      );
      const told = await Promise.allSettled(
        people.map((p) =>
          realtime.publish(realtimeRooms.user(org, p.user_id), CHAT_EVENTS.channels, {}),
        ),
      );
      // Best effort: whoever misses it has the right list with the next page or connection.
      const failed = told.find((r) => r.status === 'rejected');
      if (failed)
        logger?.warn('chat list push failed', { eventId: event.id, error: String(failed.reason) });
    },
  };
}
