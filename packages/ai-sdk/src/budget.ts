import { UNPRICED_MONTHLY_TOKEN_BUDGET, type AiPolicy, type ChatMessage } from './types.js';

/** Default completion allowance reserved when the caller does not set `maxTokens`. */
export const DEFAULT_MAX_TOKENS = 1024;
export const MAX_MAX_TOKENS = 32_768;

/** Conservative token estimate of a text (about 4 characters per token). */
export function estimateTextTokens(text: string): number {
  return text.length === 0 ? 0 : Math.ceil(text.length / 4) + 1;
}

/** What a chat call may consume at most: the prompt estimate plus the completion allowance. */
export function estimateChatTokens(messages: readonly ChatMessage[], maxTokens: number): number {
  return messages.reduce((sum, m) => sum + estimateTextTokens(m.content) + 4, 0) + maxTokens;
}

export function estimateEmbedTokens(input: readonly string[]): number {
  return input.reduce((sum, t) => sum + estimateTextTokens(t), 0);
}

/** Cost in micro-units, rounded up (never under-charges a budget). */
export function costMicros(tokens: number, costPer1kTokensMicros: number): number {
  if (tokens <= 0 || costPer1kTokensMicros <= 0) return 0;
  return Math.ceil((tokens * costPer1kTokensMicros) / 1000);
}

/** Start of the budget period (UTC calendar month) containing `now`. */
export function budgetPeriodStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export interface BudgetCheck {
  usedTokens: number;
  usedCostMicros: number;
  reserveTokens: number;
  reserveCostMicros: number;
  tokenBudget: number | null;
  costBudgetMicros: number | null;
}

/** The token budget of one request: the policy's own, or the stand-in when a cost budget cannot bite (no price). */
export function tokenBudgetFor(
  policy: Pick<AiPolicy, 'monthlyTokenBudget' | 'monthlyCostBudgetMicros'>,
  costPer1kTokensMicros: number,
): number | null {
  if (policy.monthlyTokenBudget !== null) return policy.monthlyTokenBudget;
  return policy.monthlyCostBudgetMicros !== null && costPer1kTokensMicros <= 0
    ? UNPRICED_MONTHLY_TOKEN_BUDGET
    : null;
}

/** Which budget a reservation would exceed, if any. A reservation that lands exactly on the budget is allowed. */
export function exceededBudget(c: BudgetCheck): 'tokens' | 'cost' | null {
  if (c.tokenBudget !== null && c.usedTokens + c.reserveTokens > c.tokenBudget) return 'tokens';
  if (c.costBudgetMicros !== null && c.usedCostMicros + c.reserveCostMicros > c.costBudgetMicros) {
    return 'cost';
  }
  return null;
}
