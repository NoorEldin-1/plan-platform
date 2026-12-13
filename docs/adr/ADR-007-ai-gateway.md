# ADR-007: Provider-independent AI gateway

Status: Accepted. Date: 2026-12-13.

## Context
PLAN must offer AI features without locking a tenant to one vendor, without leaking data to a hosted provider unless the tenant allows it, and without unbounded cost.

## Decision
All model calls go through one gateway (`@plan/ai-sdk` plus the `ai-gateway` API module).
- Every provider speaks the OpenAI-compatible API, so hosted APIs, LiteLLM, vLLM and Ollama plug in by configuration. Embeddings are 768 dimensions (pgvector).
- A per-tenant policy decides allowed providers and models, whether external providers may be used, monthly token and cost budgets, retention of prompts and outputs, and redaction patterns. A hosted provider also needs the `ai.external_providers` feature flag.
- Redaction runs before text leaves the process. Every request and every refusal is audited without prompt text or keys.
- Failures (timeout, 5xx, rate limit, malformed answer) become HTTP 503 `AI_UNAVAILABLE` with a per-provider circuit breaker; features degrade gracefully.
- Test doubles refuse to start in production unless explicitly allowed.

## Consequences
- One place to enforce policy, budget, audit and retention. Adding a provider is configuration.
- Budgets are soft caps based on estimates (non-Latin text may be undercounted).
- Provider-specific features beyond chat and embeddings are out of scope until needed.
