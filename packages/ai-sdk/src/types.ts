/** Fixed embedding dimension of the platform (pgvector columns are `vector(768)`). */
export const EMBEDDING_DIMENSION = 768;

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** For `tool` messages: the call being answered. */
  toolCallId?: string;
  /** For `assistant` messages of a tool-using conversation: the calls the model made in that turn. */
  toolCalls?: ToolCall[];
}

/** An OpenAI-style function tool. `parameters` is a JSON Schema object. */
export interface ToolDefinition {
  name: string;
  description?: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Parsed JSON arguments (a provider answer with unparseable arguments is rejected as malformed). */
  arguments: Record<string, unknown>;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
}

/** Local = runs inside the deployment boundary (mock, Ollama, vLLM, an on-prem LiteLLM). External = a hosted API. */
export type ProviderKind = 'local' | 'external';

export interface ProviderChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  maxTokens: number;
  /** Sampling temperature (provider default when absent). */
  temperature?: number;
  signal: AbortSignal;
}

export interface ProviderChatResult {
  content: string | null;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  finishReason: string;
}

export interface ProviderEmbedRequest {
  model: string;
  input: string[];
  signal: AbortSignal;
}

export interface ProviderEmbedResult {
  vectors: number[][];
  usage: TokenUsage;
}

/**
 * A model provider. Every implementation speaks (or adapts to) the OpenAI-compatible API, so LiteLLM, Ollama, vLLM
 * and hosted APIs plug in by configuration.
 */
export interface AiProvider {
  readonly id: string;
  readonly kind: ProviderKind;
  /** Chat models this provider offers (the first is its default). */
  readonly chatModels: readonly string[];
  /** Embedding model (must produce {@link EMBEDDING_DIMENSION}-d vectors), or null when the provider has none. */
  readonly embeddingModel: string | null;
  /** Cost of 1,000 tokens in micro-units of the billing currency (0 for local providers). */
  readonly costPer1kTokensMicros: number;
  chat(req: ProviderChatRequest): Promise<ProviderChatResult>;
  embed(req: ProviderEmbedRequest): Promise<ProviderEmbedResult>;
}

/** Custom redaction pattern stored in the tenant policy. */
export interface RedactionPattern {
  name: string;
  /** A JavaScript regular expression source (validated: bounded length, no nested quantifiers). */
  pattern: string;
}

export interface RedactionRules {
  emails: boolean;
  phones: boolean;
  tokens: boolean;
  customPatterns: RedactionPattern[];
}

/** Per-tenant AI policy (`ai_policies`). */
export interface AiPolicy {
  /** Providers this tenant may use. Empty = every configured LOCAL provider (external ones must be listed). */
  allowedProviders: string[];
  /** Models this tenant may use. Empty = every model of an allowed provider. */
  allowedModels: string[];
  /** Hosted (external) providers are allowed at all (also needs the `ai.external_providers` feature flag). */
  externalProvidersAllowed: boolean;
  defaultProvider: string | null;
  defaultModel: string | null;
  /**
   * Monthly (UTC calendar month) token budget; null = none of its own. A provider without a price cannot use up the
   * cost budget, so {@link UNPRICED_MONTHLY_TOKEN_BUDGET} stands in for it there.
   */
  monthlyTokenBudget: number | null;
  /** Monthly cost budget in micro-units; null = unlimited. */
  monthlyCostBudgetMicros: number | null;
  /** Prompts and outputs are kept this many days (0 = never stored). Audit metadata is kept. */
  retentionDays: number;
  redaction: RedactionRules;
}

/** What an organization may spend in a month until its administrators decide otherwise: 20 USD. */
export const DEFAULT_MONTHLY_COST_BUDGET_MICROS = 20_000_000;
/** The same protection where the provider has no price configured, in tokens. */
export const UNPRICED_MONTHLY_TOKEN_BUDGET = 50_000_000;

export const DEFAULT_AI_POLICY: Readonly<AiPolicy> = Object.freeze({
  allowedProviders: [],
  allowedModels: [],
  externalProvidersAllowed: false,
  defaultProvider: null,
  defaultModel: null,
  monthlyTokenBudget: null,
  monthlyCostBudgetMicros: DEFAULT_MONTHLY_COST_BUDGET_MICROS,
  retentionDays: 30,
  redaction: Object.freeze({ emails: true, phones: true, tokens: true, customPatterns: [] }),
}) as Readonly<AiPolicy>;

/** The feature flags the gateway reads (same shape as the tenant-settings `FeatureFlagsService`). */
export interface AiFeatureFlags {
  isEnabled(orgId: string, key: 'ai' | 'ai.external_providers'): Promise<boolean>;
}

export interface CompleteRequest {
  orgId: string;
  /** The acting user (null for system work). */
  actorId: string | null;
  /** What the call is for, e.g. `assistant.summary` (audited). */
  purpose: string;
  /** The action the caller is permitted to take with the answer (audited), default `read_only`. */
  permittedAction?: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  correlationId: string | null;
  /** Explicit provider / model; otherwise the tenant default, then the deployment default. */
  provider?: string;
  model?: string;
  maxTokens?: number;
  /** Sampling temperature 0-2 (provider default when absent). */
  temperature?: number;
}

export interface CompleteResult {
  usageId: string;
  provider: string;
  model: string;
  content: string | null;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  costMicros: number;
  /** How many values were redacted before sending. */
  redactions: number;
}

export interface EmbedRequest {
  orgId: string;
  actorId: string | null;
  purpose: string;
  input: string[];
  correlationId: string | null;
  provider?: string;
}

export interface EmbedResult {
  usageId: string;
  provider: string;
  model: string;
  vectors: number[][];
  usage: TokenUsage;
  costMicros: number;
  redactions: number;
}

export type UsageOutcome = 'success' | 'unavailable' | 'error';

export interface UsageReservation {
  orgId: string;
  actorId: string | null;
  purpose: string;
  permittedAction: string;
  kind: 'chat' | 'embedding';
  provider: string;
  model: string;
  correlationId: string | null;
  /** Upper bound reserved against the budget until the call settles. */
  reservedTokens: number;
  reservedCostMicros: number;
  monthlyTokenBudget: number | null;
  monthlyCostBudgetMicros: number | null;
  now: Date;
}

export interface UsageSettlement {
  orgId: string;
  usageId: string;
  actorId: string | null;
  purpose: string;
  permittedAction: string;
  provider: string;
  model: string;
  correlationId: string | null;
  outcome: UsageOutcome;
  errorCode: string | null;
  usage: TokenUsage;
  costMicros: number;
  redactions: number;
  /** Redacted prompt / output, stored only when the tenant retains content (retentionDays > 0). */
  prompt: string | null;
  output: string | null;
}

export interface DeniedAttempt {
  orgId: string;
  actorId: string | null;
  purpose: string;
  permittedAction: string;
  provider: string | null;
  model: string | null;
  correlationId: string | null;
  code: string;
  reason: string;
}

/** Persistence the gateway needs (the API implements it on PostgreSQL under RLS). */
export interface AiGatewayStore {
  loadPolicy(orgId: string): Promise<AiPolicy>;
  /** Atomically checks the monthly budget and records a pending usage row; throws AiBudgetExceededError. */
  reserve(reservation: UsageReservation): Promise<{ usageId: string }>;
  /** Replaces the reservation with the actual usage and writes the audit row. */
  settle(settlement: UsageSettlement): Promise<void>;
  /** Audits a refused request (policy, flag or budget). Must never throw. */
  recordDenied(attempt: DeniedAttempt): Promise<void>;
}
