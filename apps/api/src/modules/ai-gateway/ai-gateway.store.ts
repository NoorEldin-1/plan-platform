import { Logger } from '@nestjs/common';
import { Prisma, setTenantContext, type PrismaClient, type Tx } from '@plan/database';
import {
  AiBudgetExceededError,
  budgetPeriodStart,
  DEFAULT_AI_POLICY,
  exceededBudget,
  type AiGatewayStore,
  type AiPolicy,
  type DeniedAttempt,
  type RedactionPattern,
  type UsageReservation,
  type UsageSettlement,
} from '@plan/ai-sdk';

/** One logger for the AI gateway module (store, settle reconciliation). */
export const aiGatewayLogger = new Logger('AiGateway');

type PolicyRow = Awaited<ReturnType<Tx['aiPolicy']['findFirstOrThrow']>>;

/** Maps a stored policy row to the gateway's policy (no row = platform defaults). */
export function policyFromRow(row: PolicyRow | null): AiPolicy {
  if (!row) {
    return {
      ...DEFAULT_AI_POLICY,
      redaction: { ...DEFAULT_AI_POLICY.redaction, customPatterns: [] },
    };
  }
  return {
    allowedProviders: [...row.allowedProviders],
    allowedModels: [...row.allowedModels],
    externalProvidersAllowed: row.externalProvidersAllowed,
    defaultProvider: row.defaultProvider,
    defaultModel: row.defaultModel,
    monthlyTokenBudget: row.monthlyTokenBudget === null ? null : Number(row.monthlyTokenBudget),
    monthlyCostBudgetMicros:
      row.monthlyCostBudgetMicros === null ? null : Number(row.monthlyCostBudgetMicros),
    retentionDays: row.retentionDays,
    redaction: {
      emails: row.redactEmails,
      phones: row.redactPhones,
      tokens: row.redactTokens,
      customPatterns: Array.isArray(row.customRedactionPatterns)
        ? (row.customRedactionPatterns as unknown as RedactionPattern[])
        : [],
    },
  };
}

/**
 * Month-to-date spend: settled rows count what they used; pending rows and rows the worker closed as abandoned (the
 * provider may have answered) count what they reserved, never 0.
 */
export async function monthToDate(
  tx: Tx,
  orgId: string,
  now: Date,
): Promise<{ tokens: number; costMicros: number }> {
  const start = budgetPeriodStart(now);
  const rows = await tx.$queryRaw<{ tokens: bigint; cost: bigint }[]>`
    SELECT COALESCE(SUM(CASE WHEN "status" = 'pending' OR "outcome" = 'abandoned' THEN "reserved_tokens"
                             ELSE "prompt_tokens" + "completion_tokens" END), 0)::bigint AS tokens,
           COALESCE(SUM(CASE WHEN "status" = 'pending' OR "outcome" = 'abandoned' THEN "reserved_cost_micros"
                             ELSE "cost_micros" END), 0)::bigint AS cost
      FROM "ai_usage"
     WHERE "organization_id" = ${orgId}::uuid AND "created_at" >= ${start}`;
  return { tokens: Number(rows[0]?.tokens ?? 0n), costMicros: Number(rows[0]?.cost ?? 0n) };
}

/**
 * PostgreSQL implementation of the gateway store, under RLS (one tenant transaction per step). The budget check and
 * the pending row are written under a per-tenant advisory lock, so concurrent requests can never overspend: each one
 * sees every reservation committed before it.
 */
export class PrismaAiGatewayStore implements AiGatewayStore {
  constructor(private readonly db: PrismaClient) {}

  private tx<T>(orgId: string, userId: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.$transaction(
      async (tx) => {
        await setTenantContext(tx, { orgId, ...(userId ? { userId } : {}) });
        return fn(tx);
      },
      { timeout: 15_000, maxWait: 5_000 },
    );
  }

  async loadPolicy(orgId: string): Promise<AiPolicy> {
    return this.tx(orgId, null, async (tx) =>
      policyFromRow(await tx.aiPolicy.findFirst({ where: { organizationId: orgId } })),
    );
  }

  async reserve(r: UsageReservation): Promise<{ usageId: string }> {
    return this.tx(r.orgId, r.actorId, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:ai-budget:${r.orgId}`}, 0))`;
      if (r.monthlyTokenBudget !== null || r.monthlyCostBudgetMicros !== null) {
        const used = await monthToDate(tx, r.orgId, r.now);
        const over = exceededBudget({
          usedTokens: used.tokens,
          usedCostMicros: used.costMicros,
          reserveTokens: r.reservedTokens,
          reserveCostMicros: r.reservedCostMicros,
          tokenBudget: r.monthlyTokenBudget,
          costBudgetMicros: r.monthlyCostBudgetMicros,
        });
        if (over) throw new AiBudgetExceededError(over);
      }
      const row = await tx.aiUsage.create({
        data: {
          organizationId: r.orgId,
          actorUserId: r.actorId,
          purpose: r.purpose,
          permittedAction: r.permittedAction,
          kind: r.kind,
          provider: r.provider,
          model: r.model,
          reservedTokens: r.reservedTokens,
          reservedCostMicros: BigInt(r.reservedCostMicros),
          correlationId: r.correlationId,
          createdAt: r.now,
        },
        select: { id: true },
      });
      return { usageId: row.id };
    });
  }

  async settle(s: UsageSettlement): Promise<void> {
    await this.tx(s.orgId, s.actorId, async (tx) => {
      const audit = await tx.auditLog.create({
        data: {
          organizationId: s.orgId,
          actorUserId: s.actorId,
          operation: 'ai.request',
          resourceType: 'ai_usage',
          resourceId: s.usageId,
          // Metadata only: never the prompt, the output or any secret.
          summary: {
            provider: s.provider,
            model: s.model,
            purpose: s.purpose,
            permittedAction: s.permittedAction,
            outcome: s.outcome,
            ...(s.errorCode ? { errorCode: s.errorCode } : {}),
            promptTokens: s.usage.promptTokens,
            completionTokens: s.usage.completionTokens,
            costMicros: s.costMicros,
            redactions: s.redactions,
          },
          outcome: s.outcome === 'success' ? 'success' : 'failure',
          correlationId: s.correlationId,
        },
        select: { id: true },
      });
      const updated = await tx.aiUsage.updateMany({
        where: { organizationId: s.orgId, id: s.usageId, status: 'pending' },
        data: {
          status: 'settled',
          outcome: s.outcome,
          errorCode: s.errorCode,
          promptTokens: s.usage.promptTokens,
          completionTokens: s.usage.completionTokens,
          costMicros: BigInt(s.costMicros),
          redactions: s.redactions,
          prompt: s.prompt,
          output: s.output,
          auditLogId: audit.id,
          settledAt: new Date(),
        },
      });
      if (updated.count !== 1) throw new Error(`AI usage ${s.usageId} is not pending`);
    });
  }

  async recordDenied(a: DeniedAttempt): Promise<void> {
    try {
      await this.tx(a.orgId, a.actorId, (tx) =>
        tx.auditLog.create({
          data: {
            organizationId: a.orgId,
            actorUserId: a.actorId,
            operation: 'ai.denied',
            resourceType: 'ai_gateway',
            resourceId: null,
            summary: {
              provider: a.provider,
              model: a.model,
              purpose: a.purpose,
              permittedAction: a.permittedAction,
              code: a.code,
              reason: a.reason,
            } satisfies Prisma.InputJsonValue,
            outcome: 'denied',
            correlationId: a.correlationId,
          },
        }),
      );
    } catch (error) {
      // Auditing a refusal must never turn the refusal into a 500, but it is logged.
      aiGatewayLogger.warn(`ai.denied audit row could not be written: ${String(error)}`);
    }
  }
}
