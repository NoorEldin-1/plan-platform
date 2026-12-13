import { budgetPeriodStart, exceededBudget } from './budget.js';
import { AiBudgetExceededError } from './errors.js';
import {
  DEFAULT_AI_POLICY,
  type AiGatewayStore,
  type AiPolicy,
  type DeniedAttempt,
  type UsageReservation,
  type UsageSettlement,
} from './types.js';

export interface MemoryUsageRow {
  id: string;
  orgId: string;
  createdAt: Date;
  status: 'pending' | 'settled';
  reservedTokens: number;
  reservedCostMicros: number;
  settlement: UsageSettlement | null;
  reservation: UsageReservation;
}

/** In-memory {@link AiGatewayStore} for unit tests (single-threaded, so reserve is trivially atomic). */
export class InMemoryAiGatewayStore implements AiGatewayStore {
  readonly policies = new Map<string, AiPolicy>();
  readonly usage: MemoryUsageRow[] = [];
  readonly denied: DeniedAttempt[] = [];
  private seq = 0;

  setPolicy(orgId: string, patch: Partial<AiPolicy>): void {
    this.policies.set(orgId, { ...DEFAULT_AI_POLICY, ...this.policies.get(orgId), ...patch });
  }

  async loadPolicy(orgId: string): Promise<AiPolicy> {
    return this.policies.get(orgId) ?? { ...DEFAULT_AI_POLICY };
  }

  async reserve(r: UsageReservation): Promise<{ usageId: string }> {
    const start = budgetPeriodStart(r.now).getTime();
    let usedTokens = 0;
    let usedCostMicros = 0;
    for (const u of this.usage) {
      if (u.orgId !== r.orgId || u.createdAt.getTime() < start) continue;
      if (u.status === 'pending') {
        usedTokens += u.reservedTokens;
        usedCostMicros += u.reservedCostMicros;
      } else if (u.settlement) {
        usedTokens += u.settlement.usage.promptTokens + u.settlement.usage.completionTokens;
        usedCostMicros += u.settlement.costMicros;
      }
    }
    const over = exceededBudget({
      usedTokens,
      usedCostMicros,
      reserveTokens: r.reservedTokens,
      reserveCostMicros: r.reservedCostMicros,
      tokenBudget: r.monthlyTokenBudget,
      costBudgetMicros: r.monthlyCostBudgetMicros,
    });
    if (over) throw new AiBudgetExceededError(over);
    const id = `usage-${++this.seq}`;
    this.usage.push({
      id,
      orgId: r.orgId,
      createdAt: r.now,
      status: 'pending',
      reservedTokens: r.reservedTokens,
      reservedCostMicros: r.reservedCostMicros,
      settlement: null,
      reservation: r,
    });
    return { usageId: id };
  }

  async settle(s: UsageSettlement): Promise<void> {
    const row = this.usage.find((u) => u.id === s.usageId && u.orgId === s.orgId);
    if (!row) throw new Error(`unknown usage row ${s.usageId}`);
    row.status = 'settled';
    row.settlement = s;
  }

  async recordDenied(attempt: DeniedAttempt): Promise<void> {
    this.denied.push(attempt);
  }
}
