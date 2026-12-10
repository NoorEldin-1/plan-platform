# ADR-003: Transactional outbox + BullMQ

Status: Accepted. Date: 2026-12-10.

## Context
Business changes must trigger notifications, publishing, and automation without losing or double-applying events.

## Decision
- Domain events are written to `outbox_events` in the same transaction as the business mutation.
- A dispatcher in `apps/worker` reads pending rows and enqueues BullMQ jobs on Valkey, retrying safely.
- The database is the source of truth for job state; the queue is a delivery mechanism. Stuck jobs are detected and reconciled before any external resend.
- Events carry tenant, correlation ID, resource ID, revision, and schema version. Consumers store deduplication keys and tolerate replay.
- Retriable commands use `idempotency_keys`; reuse with a different payload is rejected.

## Consequences
At-least-once delivery, so consumers must be idempotent. Extra table and dispatcher to operate. Temporal remains an optional later alternative for durable workflows.
