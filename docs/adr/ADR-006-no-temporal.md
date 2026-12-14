# ADR-006: No Temporal; database-backed workflow engines

Status: Accepted. Date: 2026-12-13.

## Context
ADR-003 left Temporal open as a later alternative for durable workflows. Phase 4 adds user-defined automation next to the approval engine, and a decision is needed.

## Decision
Do not adopt Temporal. Durable state lives in PostgreSQL: approvals in `@plan/workflow-engine`, automation runs in the automation module (rules, runs, steps, timers). The API process polls due runs, and the worker fires schedule and one-time triggers. Delivery of events stays on the transactional outbox and BullMQ (ADR-003).

## Consequences
- One fewer service to install, secure, back up and monitor on a self-hosted stack, and tenant isolation (RLS) covers workflow state with no extra mapping.
- Runs are claimed with row locks and leases and are idempotent, so a crash resumes or replays safely. Run history is queryable by the same permission model.
- No long-lived code-defined workflows and no built-in versioned replay; rule definitions are data, frozen per run.
- Revisit if workflows need multi-day sagas across many external systems. The engine interface is narrow, so a Temporal-backed runner could be added behind it.
