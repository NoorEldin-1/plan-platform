import { Inject, Injectable } from '@nestjs/common';
import { withTenant, type PrismaClient, type Prisma } from '@plan/database';
import {
  budgetPeriodStart,
  compileCustomPattern,
  InvalidRedactionPatternError,
  type AiPolicy,
} from '@plan/ai-sdk';
import { DB } from '../../database/database.module.js';
import type { Actor } from '../organizations/actor.js';
import { recordChange } from '../organizations/audit.js';
import { staleVersion } from '../organizations/errors.js';
import { patternInvalid, policyInvalid } from './ai-gateway.errors.js';
import type { PutPolicyBody, UsageQuery } from './ai-gateway.schemas.js';
import { AiGatewayService } from './ai-gateway.service.js';
import { monthToDate, policyFromRow } from './ai-gateway.store.js';

export interface AiProviderDto {
  id: string;
  kind: 'local' | 'external';
  chatModels: string[];
  embeddingModel: string | null;
  default: boolean;
}

export interface AiPolicyDto {
  policy: AiPolicy;
  /** null = no stored policy yet (the platform defaults apply). */
  version: number | null;
  updatedAt: string | null;
  /** Providers configured in this deployment. */
  providers: AiProviderDto[];
}

export interface AiUsageItemDto {
  id: string;
  createdAt: string;
  actorUserId: string | null;
  purpose: string;
  permittedAction: string;
  kind: string;
  provider: string;
  model: string;
  status: string;
  outcome: string | null;
  errorCode: string | null;
  promptTokens: number;
  completionTokens: number;
  costMicros: number;
  redactions: number;
  correlationId: string | null;
  /** Prompt / output are still stored (inside the retention period). The text itself is never returned here. */
  contentRetained: boolean;
}

export interface AiUsageDto {
  period: { start: string; end: string };
  tokensUsed: number;
  costMicrosUsed: number;
  monthlyTokenBudget: number | null;
  monthlyCostBudgetMicros: number | null;
  items: AiUsageItemDto[];
}

/**
 * The tenant AI policy (`ai.manage_policy`, organization level) and the usage ledger view. Consumed by the admin
 * screens. Policy changes are audited (`ai.policy.update`) with before/after values.
 */
@Injectable()
export class AiPolicyService {
  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    private readonly gateway: AiGatewayService,
  ) {}

  async get(actor: Actor): Promise<AiPolicyDto> {
    const row = await withTenant(
      actor.organizationId,
      actor.userId,
      (tx) => tx.aiPolicy.findFirst({ where: { organizationId: actor.organizationId } }),
      { db: this.db },
    );
    return {
      policy: policyFromRow(row),
      version: row?.version ?? null,
      updatedAt: row?.updatedAt.toISOString() ?? null,
      providers: this.gateway.providers(),
    };
  }

  private validate(body: PutPolicyBody): void {
    body.redaction.customPatterns.forEach((p, i) => {
      try {
        compileCustomPattern(p);
      } catch (error) {
        if (error instanceof InvalidRedactionPatternError) throw patternInvalid(i, error);
        throw error;
      }
    });
    const names = body.redaction.customPatterns.map((p) => p.name.toLowerCase());
    if (new Set(names).size !== names.length) {
      throw policyInvalid('Redaction pattern names must be unique', {
        field: 'redaction.customPatterns',
      });
    }
    if (
      body.defaultProvider &&
      body.allowedProviders.length > 0 &&
      !body.allowedProviders.includes(body.defaultProvider)
    ) {
      throw policyInvalid('The default provider must be one of the allowed providers', {
        field: 'defaultProvider',
      });
    }
    if (
      body.defaultModel &&
      body.allowedModels.length > 0 &&
      !body.allowedModels.includes(body.defaultModel)
    ) {
      throw policyInvalid('The default model must be one of the allowed models', {
        field: 'defaultModel',
      });
    }
    const external = new Set(
      this.gateway
        .providers()
        .filter((p) => p.kind === 'external')
        .map((p) => p.id),
    );
    if (!body.externalProvidersAllowed && body.allowedProviders.some((p) => external.has(p))) {
      throw policyInvalid('Allow external providers before listing one', {
        field: 'allowedProviders',
      });
    }
  }

  async put(actor: Actor, body: PutPolicyBody): Promise<AiPolicyDto> {
    this.validate(body);
    const dedupe = (xs: string[]) => [...new Set(xs)];
    const data = {
      allowedProviders: dedupe(body.allowedProviders),
      allowedModels: dedupe(body.allowedModels),
      externalProvidersAllowed: body.externalProvidersAllowed,
      defaultProvider: body.defaultProvider,
      defaultModel: body.defaultModel,
      monthlyTokenBudget: body.monthlyTokenBudget === null ? null : BigInt(body.monthlyTokenBudget),
      monthlyCostBudgetMicros:
        body.monthlyCostBudgetMicros === null ? null : BigInt(body.monthlyCostBudgetMicros),
      retentionDays: body.retentionDays,
      redactEmails: body.redaction.emails,
      redactPhones: body.redaction.phones,
      redactTokens: body.redaction.tokens,
      customRedactionPatterns: body.redaction.customPatterns as unknown as Prisma.InputJsonValue,
      updatedByUserId: actor.userId,
    };
    await withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        // One policy per tenant: serialize writers so "create when absent" cannot race.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan:ai-policy:${actor.organizationId}`}, 0))`;
        const existing = await tx.aiPolicy.findFirst({
          where: { organizationId: actor.organizationId },
        });
        const expected = body.expectedVersion ?? null;
        if ((existing?.version ?? null) !== expected) throw staleVersion('The AI policy');
        const before = policyFromRow(existing);
        const saved = existing
          ? await tx.aiPolicy.update({ where: { id: existing.id }, data })
          : await tx.aiPolicy.create({ data: { ...data, organizationId: actor.organizationId } });
        await recordChange(tx, actor, {
          operation: 'ai.policy.update',
          resourceType: 'ai_policy',
          resourceId: saved.id,
          summary: {
            before: before as unknown as Prisma.InputJsonValue,
            after: policyFromRow(saved) as unknown as Prisma.InputJsonValue,
          },
        });
      },
      { db: this.db },
    );
    return this.get(actor);
  }

  async usage(actor: Actor, q: UsageQuery, now = new Date()): Promise<AiUsageDto> {
    return withTenant(
      actor.organizationId,
      actor.userId,
      async (tx) => {
        const [policyRow, used, rows] = await Promise.all([
          tx.aiPolicy.findFirst({ where: { organizationId: actor.organizationId } }),
          monthToDate(tx, actor.organizationId, now),
          tx.aiUsage.findMany({
            where: { organizationId: actor.organizationId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: q.limit,
            select: {
              id: true,
              createdAt: true,
              actorUserId: true,
              purpose: true,
              permittedAction: true,
              kind: true,
              provider: true,
              model: true,
              status: true,
              outcome: true,
              errorCode: true,
              promptTokens: true,
              completionTokens: true,
              costMicros: true,
              redactions: true,
              correlationId: true,
              contentPurgedAt: true,
            },
          }),
        ]);
        // Which rows still hold content, without reading the text.
        const ids = rows.map((r) => r.id);
        const retained = ids.length
          ? new Set(
              (
                await tx.$queryRaw<{ id: string }[]>`
                  SELECT "id"::text AS id FROM "ai_usage"
                   WHERE "organization_id" = ${actor.organizationId}::uuid AND "id" = ANY(${ids}::uuid[])
                     AND ("prompt" IS NOT NULL OR "output" IS NOT NULL)`
              ).map((r) => r.id),
            )
          : new Set<string>();
        const policy = policyFromRow(policyRow);
        const start = budgetPeriodStart(now);
        const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
        return {
          period: { start: start.toISOString(), end: end.toISOString() },
          tokensUsed: used.tokens,
          costMicrosUsed: used.costMicros,
          monthlyTokenBudget: policy.monthlyTokenBudget,
          monthlyCostBudgetMicros: policy.monthlyCostBudgetMicros,
          items: rows.map((r) => ({
            id: r.id,
            createdAt: r.createdAt.toISOString(),
            actorUserId: r.actorUserId,
            purpose: r.purpose,
            permittedAction: r.permittedAction,
            kind: r.kind,
            provider: r.provider,
            model: r.model,
            status: r.status,
            outcome: r.outcome,
            errorCode: r.errorCode,
            promptTokens: r.promptTokens,
            completionTokens: r.completionTokens,
            costMicros: Number(r.costMicros),
            redactions: r.redactions,
            correlationId: r.correlationId,
            contentRetained: retained.has(r.id),
          })),
        };
      },
      { db: this.db },
    );
  }
}
