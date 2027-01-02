import { CircuitBreaker } from './circuit-breaker.js';
import {
  DEFAULT_MAX_TOKENS,
  MAX_MAX_TOKENS,
  costMicros,
  estimateChatTokens,
  estimateEmbedTokens,
  tokenBudgetFor,
} from './budget.js';
import {
  AiBudgetExceededError,
  AiFeatureDisabledError,
  AiPolicyDeniedError,
  AiProviderError,
  AiUnavailableError,
  type AiPolicyDeniedReason,
} from './errors.js';
import { Redactor } from './redaction.js';
import type {
  AiFeatureFlags,
  AiGatewayStore,
  AiPolicy,
  AiProvider,
  ChatMessage,
  CompleteRequest,
  CompleteResult,
  EmbedRequest,
  EmbedResult,
  TokenUsage,
  UsageOutcome,
} from './types.js';

export const DEFAULT_PERMITTED_ACTION = 'read_only';
/** Upper bound of the text sent in one request (characters, after redaction). */
export const MAX_PROMPT_CHARS = 200_000;
export const MAX_EMBED_INPUTS = 128;

export interface AiGatewayOptions {
  providers: readonly AiProvider[];
  /** Deployment default provider id (must be one of `providers`); otherwise the first local provider. */
  defaultProvider?: string;
  store: AiGatewayStore;
  flags: AiFeatureFlags;
  /** Per-request timeout. */
  timeoutMs: number;
  breaker: { failureThreshold: number; cooldownMs: number };
  clock?: () => Date;
  /**
   * Called when recording usage fails after the provider answered or failed (log + metric hook; must not throw).
   * The answer / AiUnavailableError still reaches the caller; the row stays pending for reconciliation.
   */
  onSettleError?: (error: unknown, usageId: string) => void;
  /** Called once per request with its outcome (metrics hook; must not throw). */
  onOutcome?: (outcome: AiRequestOutcome) => void;
}

export type AiRequestOutcome =
  'success' | 'unavailable' | 'budget_exceeded' | 'policy_denied' | 'feature_disabled' | 'error';

interface Selected {
  provider: AiProvider;
  model: string;
}

/**
 * The provider-independent AI gateway. Every request goes through the same steps, in this order:
 *  1. the `ai` feature flag of the tenant;
 *  2. the tenant policy: allowed providers / models, external providers (policy AND the `ai.external_providers` flag);
 *  3. redaction of every text (e-mails, phones, secrets, tenant patterns) BEFORE anything leaves the process;
 *  4. an atomic budget reservation (the store records a pending usage row under a per-tenant lock);
 *  5. the circuit breaker, then the provider call with a timeout;
 *  6. settlement of the actual usage + an audit row (provider, model, actor, purpose, permitted action, outcome,
 *     correlation id; never secrets). Prompts and outputs are kept only per the tenant retention.
 * Provider failures never surface as 500s: they become {@link AiUnavailableError} (HTTP 503 `AI_UNAVAILABLE`).
 */
export class AiGateway {
  private readonly providers: ReadonlyMap<string, AiProvider>;
  private readonly breakers = new Map<string, CircuitBreaker>();
  private readonly defaultProviderId: string | null;
  private readonly clock: () => Date;

  constructor(private readonly options: AiGatewayOptions) {
    const map = new Map<string, AiProvider>();
    for (const p of options.providers) {
      if (map.has(p.id)) throw new Error(`duplicate AI provider id: ${p.id}`);
      map.set(p.id, p);
      this.breakers.set(
        p.id,
        new CircuitBreaker({
          failureThreshold: options.breaker.failureThreshold,
          cooldownMs: options.breaker.cooldownMs,
        }),
      );
    }
    this.providers = map;
    if (options.defaultProvider !== undefined && !map.has(options.defaultProvider)) {
      throw new Error(`default AI provider ${options.defaultProvider} is not configured`);
    }
    this.defaultProviderId =
      options.defaultProvider ?? options.providers.find((p) => p.kind === 'local')?.id ?? null;
    if (!Number.isInteger(options.timeoutMs) || options.timeoutMs <= 0) {
      throw new Error('timeoutMs must be a positive integer');
    }
    this.clock = options.clock ?? (() => new Date());
  }

  /** Configured providers (id, kind, models) for policy screens. */
  describeProviders(): {
    id: string;
    kind: AiProvider['kind'];
    chatModels: string[];
    embeddingModel: string | null;
    default: boolean;
  }[] {
    return [...this.providers.values()].map((p) => ({
      id: p.id,
      kind: p.kind,
      chatModels: [...p.chatModels],
      embeddingModel: p.embeddingModel,
      default: p.id === this.defaultProviderId,
    }));
  }

  circuitState(providerId: string): ReturnType<CircuitBreaker['state']> | null {
    return this.breakers.get(providerId)?.state() ?? null;
  }

  async complete(req: CompleteRequest): Promise<CompleteResult> {
    const action = req.permittedAction ?? DEFAULT_PERMITTED_ACTION;
    const maxTokens = Math.min(
      Math.max(1, Math.floor(req.maxTokens ?? DEFAULT_MAX_TOKENS)),
      MAX_MAX_TOKENS,
    );
    if (req.messages.length === 0) throw new RangeError('messages must not be empty');
    const callChars = (m: ChatMessage): number =>
      (m.toolCalls ?? []).reduce(
        (s, c) => s + c.name.length + JSON.stringify(c.arguments).length,
        0,
      );
    if (req.messages.reduce((s, m) => s + m.content.length + callChars(m), 0) > MAX_PROMPT_CHARS) {
      throw new RangeError(`prompt exceeds ${MAX_PROMPT_CHARS} characters`);
    }
    const temperature =
      req.temperature === undefined ? undefined : Math.min(Math.max(req.temperature, 0), 2);
    return this.run(req, action, 'chat', async (policy, sel, signal) => {
      const redactor = new Redactor(policy.redaction);
      let redactions = 0;
      const messages: ChatMessage[] = req.messages.map((m) => {
        const r = redactor.redact(m.content);
        redactions += r.count;
        return { ...m, content: r.text };
      });
      const estimate = estimateChatTokens(messages, maxTokens);
      return {
        estimate,
        redactions,
        promptText: messages.map((m) => `${m.role}: ${m.content}`).join('\n'),
        call: async () => {
          const res = await sel.provider.chat({
            model: sel.model,
            messages,
            ...(req.tools?.length
              ? {
                  tools: req.tools.map((t) =>
                    t.description ? { ...t, description: redactor.redact(t.description).text } : t,
                  ),
                }
              : {}),
            maxTokens,
            ...(temperature !== undefined ? { temperature } : {}),
            signal: signal(),
          });
          return {
            usage: res.usage,
            // Stored output is redacted like the prompt (the caller still gets the provider answer).
            outputText: redactor.redact(res.content ?? JSON.stringify(res.toolCalls)).text,
            result: (base: Base): CompleteResult => ({
              ...base,
              content: res.content,
              toolCalls: res.toolCalls,
            }),
          };
        },
      };
    });
  }

  async embed(req: EmbedRequest): Promise<EmbedResult> {
    if (req.input.length === 0 || req.input.length > MAX_EMBED_INPUTS) {
      throw new RangeError(`input must have 1 to ${MAX_EMBED_INPUTS} texts`);
    }
    if (req.input.reduce((s, t) => s + t.length, 0) > MAX_PROMPT_CHARS) {
      throw new RangeError(`input exceeds ${MAX_PROMPT_CHARS} characters`);
    }
    return this.run(req, DEFAULT_PERMITTED_ACTION, 'embedding', async (policy, sel, signal) => {
      const redactor = new Redactor(policy.redaction);
      let redactions = 0;
      const input = req.input.map((t) => {
        const r = redactor.redact(t);
        redactions += r.count;
        return r.text;
      });
      return {
        estimate: estimateEmbedTokens(input),
        redactions,
        promptText: null,
        call: async () => {
          const res = await sel.provider.embed({ model: sel.model, input, signal: signal() });
          return {
            usage: res.usage,
            outputText: null,
            result: (base: Base): EmbedResult => ({ ...base, vectors: res.vectors }),
          };
        },
      };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async run<R>(
    req: CompleteRequest | EmbedRequest,
    action: string,
    kind: 'chat' | 'embedding',
    prepare: (
      policy: AiPolicy,
      sel: Selected,
      signal: () => AbortSignal,
    ) => Promise<{
      estimate: number;
      redactions: number;
      promptText: string | null;
      call: () => Promise<{
        usage: TokenUsage;
        outputText: string | null;
        result: (base: Base) => R;
      }>;
    }>,
  ): Promise<R> {
    const { store, flags } = this.options;
    const audit = {
      orgId: req.orgId,
      actorId: req.actorId,
      purpose: req.purpose,
      permittedAction: action,
      correlationId: req.correlationId,
    };
    try {
      if (!(await flags.isEnabled(req.orgId, 'ai'))) throw new AiFeatureDisabledError();
      const policy = await store.loadPolicy(req.orgId);
      const sel = await this.select(req, policy, kind);

      let controller: AbortController | undefined;
      const prepared = await prepare(policy, sel, () => {
        controller = new AbortController();
        return controller.signal;
      });
      const reservedCost = costMicros(prepared.estimate, sel.provider.costPer1kTokensMicros);
      const { usageId } = await store
        .reserve({
          orgId: req.orgId,
          actorId: req.actorId,
          purpose: req.purpose,
          permittedAction: action,
          kind,
          provider: sel.provider.id,
          model: sel.model,
          correlationId: req.correlationId,
          reservedTokens: prepared.estimate,
          reservedCostMicros: reservedCost,
          monthlyTokenBudget: tokenBudgetFor(policy, sel.provider.costPer1kTokensMicros),
          monthlyCostBudgetMicros: policy.monthlyCostBudgetMicros,
          now: this.clock(),
        })
        .catch(async (error: unknown) => {
          if (error instanceof AiBudgetExceededError) {
            await store.recordDenied({
              ...audit,
              provider: sel.provider.id,
              model: sel.model,
              code: error.code,
              reason: error.budget,
            });
          }
          throw error;
        });

      const settle = (
        outcome: UsageOutcome,
        usage: TokenUsage,
        errorCode: string | null,
        outputText: string | null,
      ): Promise<void> => {
        return settleRaw(outcome, usage, errorCode, outputText).catch((error: unknown) => {
          try {
            this.options.onSettleError?.(error, usageId);
          } catch {
            // never let the hook break the request
          }
        });
      };
      const settleRaw = (
        outcome: UsageOutcome,
        usage: TokenUsage,
        errorCode: string | null,
        outputText: string | null,
      ): Promise<void> => {
        const keep = outcome === 'success' && policy.retentionDays > 0;
        return store.settle({
          ...audit,
          usageId,
          provider: sel.provider.id,
          model: sel.model,
          outcome,
          errorCode,
          usage,
          costMicros: costMicros(
            usage.promptTokens + usage.completionTokens,
            sel.provider.costPer1kTokensMicros,
          ),
          redactions: prepared.redactions,
          prompt: keep ? prepared.promptText : null,
          output: keep ? outputText : null,
        });
      };

      const breaker = this.breakers.get(sel.provider.id)!;
      if (!breaker.tryAcquire()) {
        await settle('unavailable', { promptTokens: 0, completionTokens: 0 }, 'circuit_open', null);
        throw new AiUnavailableError('circuit_open');
      }
      let outcome: Awaited<ReturnType<typeof prepared.call>>;
      let timer: NodeJS.Timeout | undefined;
      try {
        outcome = await Promise.race([
          prepared.call(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller?.abort();
              reject(new AiProviderError('timeout', `${sel.provider.id}: request timed out`));
            }, this.options.timeoutMs);
          }),
        ]);
      } catch (error) {
        const failure = error instanceof AiProviderError ? error : null;
        if (failure?.failure === 'rejected') breaker.release();
        else breaker.onFailure();
        const reason = failure?.failure ?? 'network_error';
        await settle(
          failure?.failure === 'rejected' ? 'error' : 'unavailable',
          { promptTokens: 0, completionTokens: 0 },
          reason,
          null,
        );
        throw new AiUnavailableError(reason, failure?.retryAfterSeconds);
      } finally {
        if (timer) clearTimeout(timer);
        controller?.abort();
      }
      breaker.onSuccess();
      // Missing usage is charged at the reserved estimate, never 0: a chat answer without completion tokens bills
      // the rest of the reservation for that part; any answer without usage at all bills the whole estimate.
      const reported = outcome.usage;
      if (reported.promptTokens + reported.completionTokens === 0) {
        outcome = { ...outcome, usage: { promptTokens: prepared.estimate, completionTokens: 0 } };
      } else if (kind === 'chat' && reported.completionTokens === 0) {
        outcome = {
          ...outcome,
          usage: {
            promptTokens: reported.promptTokens,
            completionTokens: Math.max(0, prepared.estimate - reported.promptTokens),
          },
        };
      }
      await settle('success', outcome.usage, null, outcome.outputText);
      this.report('success');
      return outcome.result({
        usageId,
        provider: sel.provider.id,
        model: sel.model,
        usage: outcome.usage,
        costMicros: costMicros(
          outcome.usage.promptTokens + outcome.usage.completionTokens,
          sel.provider.costPer1kTokensMicros,
        ),
        redactions: prepared.redactions,
      });
    } catch (error) {
      this.report(
        error instanceof AiUnavailableError
          ? 'unavailable'
          : error instanceof AiBudgetExceededError
            ? 'budget_exceeded'
            : error instanceof AiPolicyDeniedError
              ? 'policy_denied'
              : error instanceof AiFeatureDisabledError
                ? 'feature_disabled'
                : 'error',
      );
      throw error;
    }
  }

  private report(outcome: AiRequestOutcome): void {
    try {
      this.options.onOutcome?.(outcome);
    } catch {
      // metrics must never break a request
    }
  }

  private async select(
    req: CompleteRequest | EmbedRequest,
    policy: AiPolicy,
    kind: 'chat' | 'embedding',
  ): Promise<Selected> {
    const deny = async (
      reason: AiPolicyDeniedReason,
      provider: string | null,
      model: string | null,
    ): Promise<never> => {
      await this.options.store.recordDenied({
        orgId: req.orgId,
        actorId: req.actorId,
        purpose: req.purpose,
        permittedAction:
          'permittedAction' in req
            ? (req.permittedAction ?? DEFAULT_PERMITTED_ACTION)
            : DEFAULT_PERMITTED_ACTION,
        correlationId: req.correlationId,
        provider,
        model,
        code: 'AI_POLICY_DENIED',
        reason,
      });
      throw new AiPolicyDeniedError(reason);
    };
    if (this.providers.size === 0) throw new AiUnavailableError('not_configured');
    const providerId = req.provider ?? policy.defaultProvider ?? this.defaultProviderId;
    const provider = providerId ? this.providers.get(providerId) : undefined;
    if (!provider) {
      // A provider the tenant asked for that this deployment does not run: unavailable, not a policy matter.
      throw new AiUnavailableError('provider_not_configured');
    }
    if (provider.kind === 'external') {
      const flag = await this.options.flags.isEnabled(req.orgId, 'ai.external_providers');
      if (!flag || !policy.externalProvidersAllowed) {
        return deny('external_providers_disabled', provider.id, null);
      }
      if (!policy.allowedProviders.includes(provider.id))
        return deny('provider_not_allowed', provider.id, null);
    } else if (
      policy.allowedProviders.length > 0 &&
      !policy.allowedProviders.includes(provider.id)
    ) {
      return deny('provider_not_allowed', provider.id, null);
    }
    let model: string;
    if (kind === 'embedding') {
      if (!provider.embeddingModel) return deny('embeddings_not_supported', provider.id, null);
      model = provider.embeddingModel;
    } else {
      const requested =
        ('model' in req ? req.model : undefined) ??
        (policy.defaultModel && provider.chatModels.includes(policy.defaultModel)
          ? policy.defaultModel
          : undefined) ??
        provider.chatModels[0]!;
      if (!provider.chatModels.includes(requested))
        return deny('model_not_available', provider.id, requested);
      model = requested;
    }
    if (
      kind === 'chat' &&
      policy.allowedModels.length > 0 &&
      !policy.allowedModels.includes(model)
    ) {
      return deny('model_not_allowed', provider.id, model);
    }
    return { provider, model };
  }
}

interface Base {
  usageId: string;
  provider: string;
  model: string;
  usage: TokenUsage;
  costMicros: number;
  redactions: number;
}
