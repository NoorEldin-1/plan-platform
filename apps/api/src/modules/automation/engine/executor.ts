import { Inject, Injectable, Logger } from '@nestjs/common';
import { getMetrics } from '@plan/observability';
import { Prisma, type PrismaClient, type Tx } from '@plan/database';
import { can, orgResource } from '@plan/permissions';
import { workflowDefinition } from '@plan/validation';
import { MembershipService } from '../../../auth/membership.service.js';
import { DB } from '../../../database/database.module.js';
import type { Actor } from '../../organizations/actor.js';
import { holdsAnywhere } from '../../organizations/authz.js';
import { inOrg } from '../actions/actions.js';
import { AutomationRegistry } from '../actions/registry.js';
import { AUTOMATION_FEATURE, type AutomationFeature } from '../automation.config.js';
import { RUN_ERROR } from '../automation.errors.js';
import { ENGINE_LIMITS, chainVerdict, overRateLimit, retryDelayMs } from './guards.js';
import { ActionError, toStepError, type StepError } from './sanitize.js';
import { conditionsHold, resolveTemplate, type TriggerSnapshot } from './template.js';

type RunRow = Prisma.WorkflowRunGetPayload<object>;

export type RunOutcome =
  'not_claimed' | 'succeeded' | 'skipped' | 'failed' | 'blocked' | 'cancelled' | 'retry_scheduled';

const MAX_OUTPUT_BYTES = 4096;

function boundedOutput(output: Record<string, unknown>): Prisma.InputJsonValue {
  const text = JSON.stringify(output);
  return (text.length <= MAX_OUTPUT_BYTES ? output : { truncated: true }) as Prisma.InputJsonValue;
}

async function withDeadline<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctrl = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      fn(ctrl.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => {
            ctrl.abort();
            const e = new Error('step timed out');
            e.name = 'TimeoutError';
            reject(e);
          },
          Math.max(1, ms),
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Executes one run. Each attempt: claim (row lock, lease), gate checks (feature, workflow enabled, loop / depth,
 * volume), pinned version, conditions, then the steps. Before EVERY step the run identity is rebuilt from the
 * database (active organization, active membership, current grants, `automation.manage`) and the action's own
 * permission is checked; the action's service calls then re-check resource scope. Step outcomes are recorded one
 * row per attempt; a step that already succeeded under the same idempotency key is never executed again.
 */
@Injectable()
export class AutomationExecutor {
  private readonly logger = new Logger(AutomationExecutor.name);

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly registry: AutomationRegistry,
    private readonly memberships: MembershipService,
    @Inject(AUTOMATION_FEATURE) private readonly feature: AutomationFeature,
  ) {}

  /**
   * Claims the run (row lock + lease). The volume limit is decided here, atomically: the first attempt of a run takes
   * a per-workflow advisory lock, counts the runs of the workflow admitted in the last minute and either admits this
   * one (sets `started_at`, which the next claimer counts) or blocks it, all in this transaction. Concurrent runners
   * and a tick that claims a whole burst therefore never admit more than `maxRunsPerMinute`.
   */
  private claim(
    orgId: string,
    runId: string,
    now: Date,
  ): Promise<RunRow | 'exhausted' | 'rate_limited' | { intakeCapped: number } | null> {
    return inOrg(this.db, orgId, async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM workflow_runs
         WHERE id = ${runId}::uuid AND organization_id = ${orgId}::uuid
           AND ((status = 'queued' AND next_attempt_at <= ${now}) OR (status = 'running' AND lease_until < ${now}))
         FOR UPDATE SKIP LOCKED`;
      if (locked.length === 0) return null;
      const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: runId } });
      if (run.triggerType === 'intake_capped') {
        // Not a run: the marker of runs the intake cap did not record. Settled (again) as blocked, and the runs
        // dropped since it was last settled are reported.
        const snap = (run.triggerSnapshot ?? {}) as { dropped?: number; unreported?: number };
        await tx.workflowRun.update({
          where: { id: runId },
          data: {
            status: 'blocked',
            leaseUntil: null,
            finishedAt: now,
            triggerSnapshot: { ...snap, unreported: 0 },
            errorCode: RUN_ERROR.INTAKE_CAPPED,
            errorMessage: `${snap.dropped ?? 0} runs were not recorded: the workflow exceeded about ${ENGINE_LIMITS.maxIntakePerMinute} triggers per minute`,
          },
        });
        return { intakeCapped: snap.unreported ?? 0 };
      }
      if (run.attempts >= run.maxAttempts) {
        // An attempt died without settling (lease expired) and no attempt is left.
        await tx.workflowRun.update({
          where: { id: runId },
          data: {
            status: 'failed',
            leaseUntil: null,
            finishedAt: now,
            errorCode: RUN_ERROR.TIMEOUT,
            errorMessage: 'The run did not finish within its time limit',
          },
        });
        return 'exhausted';
      }
      if (run.attempts === 0) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`automation-rate:${run.workflowId}`}, 0))`;
        const recent = await tx.workflowRun.count({
          where: {
            organizationId: run.organizationId,
            workflowId: run.workflowId,
            id: { not: run.id },
            startedAt: { gt: new Date(now.getTime() - 60_000) },
          },
        });
        if (overRateLimit(recent)) {
          await tx.workflowRun.update({
            where: { id: runId },
            data: {
              status: 'blocked',
              attempts: { increment: 1 },
              leaseUntil: null,
              finishedAt: now,
              errorCode: RUN_ERROR.RATE_LIMITED,
              errorMessage: `A workflow may start at most ${ENGINE_LIMITS.maxRunsPerMinute} runs per minute`,
            },
          });
          return 'rate_limited';
        }
      }
      return tx.workflowRun.update({
        where: { id: runId },
        data: {
          status: 'running',
          attempts: { increment: 1 },
          leaseUntil: new Date(
            now.getTime() + ENGINE_LIMITS.runTimeLimitMs + ENGINE_LIMITS.leaseGraceMs,
          ),
          startedAt: run.startedAt ?? now,
          errorCode: null,
          errorMessage: null,
        },
      });
    });
  }

  private async settle(
    run: RunRow,
    status: 'succeeded' | 'skipped' | 'failed' | 'blocked' | 'cancelled',
    now: Date,
    error?: { code: string; message: string },
  ): Promise<void> {
    await inOrg(this.db, run.organizationId, (tx) =>
      tx.workflowRun.update({
        where: { id: run.id },
        data: {
          status,
          leaseUntil: null,
          finishedAt: now,
          errorCode: error?.code ?? null,
          errorMessage: error?.message ?? null,
        },
      }),
    );
    getMetrics().automationRuns.inc({ status });
  }

  private async scheduleRetry(run: RunRow, now: Date, error: StepError): Promise<RunOutcome> {
    if (run.attempts >= run.maxAttempts) {
      await this.settle(run, 'failed', now, error);
      return 'failed';
    }
    await inOrg(this.db, run.organizationId, (tx) =>
      tx.workflowRun.update({
        where: { id: run.id },
        data: {
          status: 'queued',
          leaseUntil: null,
          nextAttemptAt: new Date(now.getTime() + retryDelayMs(run.attempts)),
          errorCode: error.code,
          errorMessage: error.message,
        },
      }),
    );
    return 'retry_scheduled';
  }

  /** The run identity as it is NOW; null when it may no longer run automations in this organization. */
  async identity(run: RunRow): Promise<Actor | null> {
    const m = await inOrg(this.db, run.organizationId, (tx) =>
      tx.membership.findFirst({
        where: { id: run.runAsMembershipId, organizationId: run.organizationId },
        select: { userId: true },
      }),
    );
    if (!m) return null;
    try {
      const active = await this.memberships.loadActiveOrganization(m.userId, run.organizationId);
      if (!can(active.principal, 'automation.manage', orgResource(run.organizationId))) return null;
      return {
        userId: m.userId,
        organizationId: run.organizationId,
        membershipId: active.membershipId,
        principal: active.principal,
        correlationId: run.correlationId,
      };
    } catch {
      return null; // suspended, removed, organization not active
    }
  }

  async execute(orgId: string, runId: string, now: Date = new Date()): Promise<RunOutcome> {
    const claimed = await this.claim(orgId, runId, now);
    if (claimed === null) return 'not_claimed';
    if (claimed === 'exhausted') return 'failed';
    if (typeof claimed === 'object' && 'intakeCapped' in claimed) {
      if (claimed.intakeCapped > 0)
        getMetrics().automationRuns.inc({ status: 'intake_capped' }, claimed.intakeCapped);
      return 'blocked';
    }
    if (claimed === 'rate_limited') {
      getMetrics().automationRuns.inc({ status: 'blocked' });
      return 'blocked';
    }
    const run = claimed;
    try {
      return await this.attempt(run, now);
    } catch (e) {
      // Infrastructure failure outside a step (database down, ...): transient, never recorded verbatim.
      this.logger.error(
        `automation run ${run.id} attempt failed: ${e instanceof Error ? e.name : 'error'}`,
      );
      return this.scheduleRetry(run, now, toStepError(e));
    }
  }

  private async attempt(run: RunRow, now: Date): Promise<RunOutcome> {
    const deadline = Date.now() + ENGINE_LIMITS.runTimeLimitMs;

    if (!(await this.feature.isEnabled(run.organizationId))) {
      await this.settle(run, 'blocked', now, {
        code: RUN_ERROR.FEATURE_DISABLED,
        message: 'Automation is not enabled for the organization',
      });
      return 'blocked';
    }
    const gate = await inOrg(this.db, run.organizationId, async (tx) => {
      const workflow = await tx.workflow.findFirst({
        where: { id: run.workflowId, organizationId: run.organizationId },
        select: { enabled: true, archivedAt: true },
      });
      const version = await tx.workflowVersion.findFirst({
        where: { id: run.workflowVersionId, organizationId: run.organizationId },
      });
      return { workflow, version };
    });

    // A replay is an explicit, audited decision of an administrator: it runs even if the workflow was disabled since.
    if (run.triggerType !== 'replay' && (!gate.workflow?.enabled || gate.workflow.archivedAt)) {
      await this.settle(run, 'cancelled', now, {
        code: RUN_ERROR.WORKFLOW_DISABLED,
        message: 'The workflow was disabled before the run started',
      });
      return 'cancelled';
    }
    const chain = chainVerdict(run);
    if (!chain.ok) {
      await this.settle(run, 'blocked', now, { code: chain.code, message: chain.message });
      return 'blocked';
    }
    const parsed = workflowDefinition.safeParse(gate.version?.definition);
    if (!gate.version || !parsed.success) {
      await this.settle(run, 'failed', now, {
        code: RUN_ERROR.DEFINITION_INVALID,
        message: 'The pinned workflow version is not valid',
      });
      return 'failed';
    }
    const definition = parsed.data;
    const trigger = (run.triggerSnapshot ?? {}) as TriggerSnapshot;
    if (!conditionsHold(definition.conditions, trigger)) {
      await this.settle(run, 'skipped', now, {
        code: RUN_ERROR.CONDITIONS_NOT_MET,
        message: 'The trigger did not meet the conditions',
      });
      return 'skipped';
    }

    for (const [i, step] of definition.actions.entries()) {
      const idempotencyKey = `${run.idempotencyRoot}:${i}`;
      if (await this.alreadyDone(run.organizationId, idempotencyKey)) {
        await this.record(run, i, step.key, idempotencyKey, 'skipped', now, {
          output: { alreadyDone: true },
        });
        continue;
      }

      // Entitlements are re-checked before every step: the feature switched off mid-run stops the run here.
      if (i > 0 && !(await this.feature.isEnabled(run.organizationId))) {
        const err = {
          code: RUN_ERROR.FEATURE_DISABLED,
          message: 'Automation is not enabled for the organization',
        };
        await this.record(run, i, step.key, idempotencyKey, 'denied', now, { error: err });
        await this.settle(run, 'blocked', now, err);
        return 'blocked';
      }
      const actor = await this.identity(run);
      if (!actor) {
        const err = {
          code: RUN_ERROR.IDENTITY_REVOKED,
          message: 'The run identity may no longer run automations in this organization',
        };
        await this.record(run, i, step.key, idempotencyKey, 'denied', now, { error: err });
        await this.settle(run, 'failed', now, err);
        return 'failed';
      }
      const action = this.registry.get(step.key);
      if (!action) {
        const err = {
          code: RUN_ERROR.UNSUPPORTED_ACTION,
          message: `Unsupported action ${step.key}`,
        };
        await this.record(run, i, step.key, idempotencyKey, 'failed', now, { error: err });
        await this.settle(run, 'failed', now, err);
        return 'failed';
      }
      const input = action.inputSchema.safeParse(
        resolveTemplate(step.input, { trigger, run: { id: run.id } }),
      );
      if (!input.success) {
        const err = {
          code: RUN_ERROR.ACTION_INPUT_INVALID,
          message: `The input of step ${i + 1} is not valid: ${input.error.issues
            .map((x) => x.path.join('.') || 'input')
            .join(', ')}`,
        };
        await this.record(run, i, step.key, idempotencyKey, 'failed', now, { error: err });
        await this.settle(run, 'failed', now, err);
        return 'failed';
      }
      if (!holdsAnywhere(actor.principal, action.requiredPermission)) {
        const err = {
          code: RUN_ERROR.ACTION_DENIED,
          message: `The run identity lacks ${action.requiredPermission}`,
        };
        await this.record(run, i, step.key, idempotencyKey, 'denied', now, { error: err });
        await this.settle(run, 'failed', now, err);
        return 'failed';
      }

      const remaining = deadline - Date.now();
      const rowId = await this.record(run, i, step.key, idempotencyKey, 'running', now);
      const seal = async (tx: Tx, output: Record<string, unknown>): Promise<void> => {
        await tx.workflowAction.update({
          where: { id: rowId },
          data: {
            status: 'succeeded',
            finishedAt: new Date(),
            output: boundedOutput(output),
            errorCode: null,
            errorMessage: null,
          },
        });
      };
      try {
        if (remaining <= 0)
          throw new ActionError(RUN_ERROR.TIMEOUT, 'The run ran out of time', { retryable: true });
        const output = await withDeadline(
          Math.min(remaining, ENGINE_LIMITS.stepTimeoutMs),
          (signal) =>
            action.execute({
              actor,
              input: input.data,
              idempotencyKey,
              run: {
                id: run.id,
                workflowId: run.workflowId,
                correlationId: run.correlationId,
                depth: run.depth,
              },
              trigger,
              now,
              signal,
              seal,
            }),
        );
        await this.finishStep(run.organizationId, rowId, 'succeeded', { output });
      } catch (e) {
        // The effect may have committed although this attempt saw an error (a step that timed out but finished,
        // a concurrent attempt that sealed the same key first): a sealed step is done, never repeated.
        if (await this.alreadyDone(run.organizationId, idempotencyKey)) {
          await this.finishStep(run.organizationId, rowId, 'skipped', {
            output: { alreadyDone: true },
          });
          continue;
        }
        const err = toStepError(e);
        await this.finishStep(run.organizationId, rowId, err.denied ? 'denied' : 'failed', {
          error: err,
        });
        if (err.retryable && !err.denied) return this.scheduleRetry(run, now, err);
        await this.settle(run, 'failed', now, err);
        return 'failed';
      }
    }
    await this.settle(run, 'succeeded', now);
    return 'succeeded';
  }

  private async record(
    run: RunRow,
    stepIndex: number,
    actionKey: string,
    idempotencyKey: string,
    status: 'running' | 'skipped' | 'failed' | 'denied',
    now: Date,
    extra: { output?: Record<string, unknown>; error?: { code: string; message: string } } = {},
  ): Promise<string> {
    const row = await inOrg(this.db, run.organizationId, (tx: Tx) =>
      tx.workflowAction.create({
        data: {
          organizationId: run.organizationId,
          runId: run.id,
          stepIndex,
          actionKey,
          idempotencyKey,
          attempt: run.attempts,
          status,
          startedAt: now,
          ...(status === 'running' ? {} : { finishedAt: now }),
          ...(extra.output ? { output: boundedOutput(extra.output) } : {}),
          ...(extra.error
            ? { errorCode: extra.error.code, errorMessage: extra.error.message }
            : {}),
        },
        select: { id: true },
      }),
    );
    return row.id;
  }

  private alreadyDone(organizationId: string, idempotencyKey: string): Promise<boolean> {
    return inOrg(this.db, organizationId, async (tx) =>
      Boolean(
        await tx.workflowAction.findFirst({
          where: { organizationId, idempotencyKey, status: 'succeeded' },
          select: { id: true },
        }),
      ),
    );
  }

  /** Settles a step row that is still `running`; a row the action sealed (or a late seal) is never overwritten. */
  private async finishStep(
    organizationId: string,
    rowId: string,
    status: 'succeeded' | 'failed' | 'denied' | 'skipped',
    extra: { output?: Record<string, unknown>; error?: { code: string; message: string } },
  ): Promise<void> {
    await inOrg(this.db, organizationId, (tx) =>
      tx.workflowAction.updateMany({
        where: { id: rowId, organizationId, status: 'running' },
        data: {
          status,
          finishedAt: new Date(),
          ...(extra.output ? { output: boundedOutput(extra.output) } : {}),
          ...(extra.error
            ? { errorCode: extra.error.code, errorMessage: extra.error.message }
            : {}),
        },
      }),
    );
  }
}
