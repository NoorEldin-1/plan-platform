import type { PrismaClient } from '@plan/database';
import { PermanentDeliveryError } from '../errors.js';
import type { WorkerFeatureFlags } from '../feature-flags.js';
import type { EventHandler } from '../handlers/registry.js';
import { inTenant } from '../tenant.js';

/** Outbox events that change the text of a retrievable source, and the source they name (`resource_id`). */
export const AI_INDEX_EVENTS: Readonly<Record<string, 'knowledge_document' | 'task' | 'project'>> =
  {
    'knowledge.document.created': 'knowledge_document',
    'knowledge.document.updated': 'knowledge_document',
    'knowledge.document.archive': 'knowledge_document',
    'task.created': 'task',
    'task.updated': 'task',
    'task.deleted': 'task',
    'project.created': 'project',
    'project.updated': 'project',
  };

export interface AiIndexHandlerDeps {
  db: PrismaClient;
  flags: WorkerFeatureFlags;
}

/** Turning `ai` on (effective change) queues every existing source of the tenant: the backfill. */
export const AI_FLAGS_EVENT = 'tenant.feature_flags.updated';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Retrieval indexer (task 4.4): marks the changed source in `ai_index_queue` (one row per source; a newer change
 * just moves `enqueued_at`). The worker never reads the source's text nor calls a model: the API (re)embeds queued
 * sources through the AI gateway, so the tenant's policy, budget, redaction and audit always apply.
 * Tenants with the `ai` feature off are skipped. Idempotent (an upsert). Turning `ai` on queues every existing
 * source (backfill), so content created while it was off becomes retrievable.
 */
export function createAiIndexHandler(deps: AiIndexHandlerDeps): EventHandler {
  const { db, flags } = deps;
  return {
    name: 'ai-index',
    eventTypes: [...Object.keys(AI_INDEX_EVENTS), AI_FLAGS_EVENT],
    async handle(event) {
      if (event.eventType === AI_FLAGS_EVENT) {
        const changes = ((event.payload ?? {}) as { changes?: Record<string, { to?: boolean }> })
          .changes;
        if (changes?.['ai']?.to !== true) return;
        if (!(await flags.isEnabled(event.organizationId, 'ai'))) return; // switched off again since
        // Idempotent (already queued sources are left alone; unchanged chunks are never re-embedded), so a replay
        // or a duplicate delivery is harmless. The database function reads only ids, never text.
        await inTenant(
          db,
          event.organizationId,
          (tx) => tx.$queryRaw`SELECT "plan_ai_enqueue_sources"(${event.organizationId}::uuid)`,
        );
        return;
      }
      const sourceType = AI_INDEX_EVENTS[event.eventType];
      if (!sourceType) throw new PermanentDeliveryError(`ai-index: unexpected ${event.eventType}`);
      if (!event.resourceId || !UUID.test(event.resourceId)) {
        throw new PermanentDeliveryError(`${event.eventType}: missing resource id`);
      }
      if (!(await flags.isEnabled(event.organizationId, 'ai'))) return;
      const sourceId = event.resourceId.toLowerCase();
      await inTenant(
        db,
        event.organizationId,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO "ai_index_queue" ("organization_id", "source_type", "source_id", "enqueued_at")
          VALUES (${event.organizationId}::uuid, ${sourceType}, ${sourceId}::uuid, clock_timestamp())
          ON CONFLICT ("organization_id", "source_type", "source_id")
          DO UPDATE SET "enqueued_at" = EXCLUDED."enqueued_at"`,
      );
    },
  };
}
