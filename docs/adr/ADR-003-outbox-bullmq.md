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

## Implementation (dispatcher in `apps/worker`)

**Cross-tenant claim without a privileged role.** `outbox_events` is under `FORCE ROW LEVEL SECURITY` and the worker runs as `plan_worker` (its own login role, `WORKER_DATABASE_URL`), so it cannot list "pending events of all tenants". Migration `20261210000400_outbox_dispatch` adds one `SECURITY DEFINER` function, `plan_outbox_claim(limit, lease_seconds, max_attempts)`, owned by `plan_migrator` and executable by `plan_worker` only (`REVOKE ... FROM PUBLIC, plan_app` in migration `20261210000500_worker_role`). It can do exactly one thing: claim due, undelivered events with `FOR UPDATE SKIP LOCKED`. A narrowly scoped policy (`outbox_dispatcher`, `TO plan_migrator`) lets the owner role see the table only while the function has raised the transaction-local flag `app.outbox_dispatch`; the flag is cleared before it returns. Everything after the claim (load the event, run the handler, mark it dispatched or failed, write delivery ledgers) runs in an ordinary transaction with `app.org_id` set to the event's tenant, under the normal `tenant_isolation` policy. Because only `plan_worker` can call the function, a compromise of the API's database credentials (`plan_app`) no longer exposes other tenants' pending events. `plan_worker` itself holds only `SELECT, UPDATE` on `outbox_events` and `SELECT, INSERT, UPDATE, DELETE` on `idempotency_keys` (the delivery ledger), and is bound by the same tenant RLS as the API after the claim. Payloads must still never hold secrets in the clear (invitation tokens are sealed).

**Event lifecycle.** `claim` increments `attempts` and pushes `available_at` forward by a lease, so an event whose worker crashed becomes due again by itself and a crash loop is bounded by the attempt budget. A failed handler sets `available_at` to `now + backoff` (exponential, capped, equal jitter) and records `last_error`; when the budget (`JOB_MAX_ATTEMPTS`) is spent, or the failure is permanent (malformed payload, undecodable token), the event gets `dead_lettered_at`. Dead letters are never claimed again; operators query `outbox_events WHERE dead_lettered_at IS NOT NULL`. An event type with no registered consumer is closed as dispatched (delivered to nobody) so it neither piles up nor burns retries. A queue (Valkey) outage releases the claim without consuming an attempt.

**Queue.** BullMQ jobs carry identifiers only (`eventId`, tenant, event type, attempt); the payload is re-read from the database by the consumer. Job ids are `<eventId>_<attempt>`. Retries are owned by the outbox, not BullMQ (`attempts: 1`).

**Idempotency.** Consumers are idempotent on the outbox event id. The invitation e-mail handler uses `@plan/notifications` `sendInvitationEmail` with a durable ledger on `idempotency_keys` (tenant scoped, `email:invitation:<eventId>`), shared by every worker process. Limit: if a process dies between the relay accepting a message and the ledger being updated, one duplicate can be sent after the claim lease (5 min) expires; e-mail offers no reconciliation API.

**Operations.** `GET /ready` on the worker health port checks PostgreSQL and Valkey (503 while either is down or while draining); `/health` is liveness. SIGTERM/SIGINT stops polling, lets active jobs finish (bounded by `WORKER_SHUTDOWN_TIMEOUT_MS`), then closes Valkey and the database. Settings: `WORKER_DATABASE_URL` (required), `VALKEY_URL`, `WORKER_CONCURRENCY`, `JOB_MAX_ATTEMPTS`, `JOB_BACKOFF_MS`, `JOB_BACKOFF_MAX_MS`, `OUTBOX_POLL_INTERVAL_MS`, `OUTBOX_BATCH_SIZE`, `OUTBOX_LEASE_SECONDS`, `QUEUE_PREFIX`, `WORKER_HEALTH_PORT`. The lease replaces a separate reconciler: stuck work is simply re-claimed.
