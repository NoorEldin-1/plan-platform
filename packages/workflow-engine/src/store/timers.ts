import type { Prisma, Tx } from '@plan/database';
import { ApprovalEngine } from '../index.js';
import { PrismaDirectory } from './directory.js';
import { eventsFromEffects } from './events.js';
import { loadRequest, saveState } from './persistence.js';

export const TIMER_AUDIT_OPERATION = 'approval.timers.fire';

export interface TimerActor {
  /** Null for the system (the worker); the user for an administrator-triggered run. */
  userId: string | null;
  correlationId?: string | null;
}

/**
 * How the outbox events and the audit row are written.
 * - `direct`: plain INSERTs (the API role holds the grants).
 * - `definer`: the SECURITY DEFINER function `plan_approval_timer_emit` (the worker role, which may not
 *   write those tables directly).
 */
export type TimerWriter = 'direct' | 'definer';

export interface FiredTimers {
  /** False when nothing was due any more (another runner fired it first, or the request closed). */
  fired: boolean;
  reminders: number;
  escalations: number;
}

/**
 * Fires the due reminder / escalation of ONE request, inside the caller's tenant transaction.
 *
 * Idempotent and safe under concurrent runners: the request row is locked FOR UPDATE first, the state is
 * reloaded under the lock, and the engine only fires a timer whose `remindedAt` / `escalatedAt` is still
 * empty. A second runner therefore blocks, then finds nothing due and writes nothing. Escalation never
 * closes a request, so no resource hook is involved.
 *
 * Uses only INSERT (no RETURNING) on the outbox and audit tables, so a role with INSERT but no UPDATE on
 * them (plan_worker) can run it.
 */
export async function fireRequestTimers(
  tx: Tx,
  organizationId: string,
  requestId: string,
  options: { now: Date; actor: TimerActor; writer?: TimerWriter },
): Promise<FiredTimers> {
  const none: FiredTimers = { fired: false, reminders: 0, escalations: 0 };
  const loaded = await loadRequest(tx, organizationId, requestId, { lock: true });
  if (!loaded || loaded.state.status !== 'pending') return none;

  const engine = new ApprovalEngine(new PrismaDirectory(tx, organizationId), () => options.now);
  const result = await engine.processTimers(loaded.state);
  if (result.effects.length === 0) return none;

  const version = await saveState(tx, loaded, result.state);
  const ctx = {
    requestId,
    version,
    resourceType: loaded.row.resourceType,
    resourceId: loaded.row.resourceId,
    resourceRevision: loaded.row.resourceRevision,
    templateKey: loaded.row.templateKey,
    templateVersion: loaded.row.templateVersion,
    submitterMembershipId: loaded.row.submitterMembershipId,
    actorMembershipId: null,
  };
  const drafts = eventsFromEffects(result.effects, ctx, result.state);
  const correlationId = options.actor.correlationId ?? null;
  if (options.writer === 'definer') {
    await tx.$queryRaw`SELECT plan_approval_timer_emit(
      ${organizationId}::uuid, ${requestId}::uuid, ${version}::int,
      ${JSON.stringify(drafts.map((d) => ({ eventType: d.eventType, payload: d.payload })))}::jsonb,
      ${correlationId}::text)::int AS written`;
  } else {
    if (drafts.length > 0) {
      await tx.outboxEvent.createMany({
        data: drafts.map((d) => ({
          organizationId,
          eventType: d.eventType,
          resourceId: requestId,
          revision: version,
          payload: d.payload as Prisma.InputJsonValue,
          correlationId,
        })),
      });
    }
    await tx.auditLog.createMany({
      data: [
        {
          organizationId,
          actorUserId: options.actor.userId,
          operation: TIMER_AUDIT_OPERATION,
          resourceType: 'approval_request',
          resourceId: requestId,
          summary: { effects: result.effects.map((e) => e.type) },
          outcome: 'success',
          correlationId,
        },
      ],
    });
  }
  return {
    fired: true,
    reminders: result.effects.filter((e) => e.type === 'reminder_due').length,
    escalations: result.effects.filter((e) => e.type === 'escalated').length,
  };
}
