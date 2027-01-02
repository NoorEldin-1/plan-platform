# Workflows

Summaries of the core state machines. Detailed behavior: spec pp.4-9.

## Project lifecycle
Draft -> Active -> On Hold <-> Active -> Delivered -> Archived. Delivery requires the required deliverables and, for a project with a procedure, every gate approved and every required stage done or merged (422 `DELIVERY_GATES_NOT_MET` names them). Archiving or deleting a project cancels the approvals waiting on its tasks, gates, change requests and client deliverables; after a restore, finished phases go for approval again. Archived is read-only; audit history is kept.

## Task states
Backlog -> To Do -> In Progress -> Submitted -> In Review -> (Pending Approval) -> Completed. Review or approval may return Changes Requested; the assignee resubmits a fresh revision. Any active task may become Blocked (reason + previous state recorded) or Cancelled. Every transition saves status history; writes use optimistic concurrency (`expectedVersion`, 409 on stale).

## Delivery procedure (v1.2)
A project created with a procedure is laid out from the locked template version: phase-1 stages `open`, everything else `locked`. Stage states: locked -> open -> in progress -> done (or `merged` by tailoring); management may reopen a done stage with a reason (later gates must be passed again and a pending request of theirs is cancelled; stages behind them lock again and keep their ticks and links). "Mark done" needs every exit criterion ticked and every required output linked; the owner of the stage (assignee or role holder) or someone with `project.update` may complete it. Locks: every stage waits for the gates of the phases before it, G2 also holds S6 and S7, S10 needs S8 done.

Gates: locked -> pending -> approved | rejected. When every non-merged stage of the phase before a gate is done, one approval request is submitted (resource `procedure_gate`, approver = the gate's role holder, else the organization owners; public submission of this resource is refused). The project's owner and managers, and organization owners, may also decide from the project (`POST /projects/:id/procedure/gates/:code/decision`): their decision settles the step and is recorded on the request under their name. Nobody decides a gate whose phase work they finished (completed a stage of it, or asked for the tailoring that finished it), owners included: 403 `SELF_APPROVAL` from the project and from Approvals. When nobody is left to ask, the gate waits for an owner or manager who did no work in the phase. Sending back is a change request on the approval. Approved: the next stages open, and a later gate whose phase is already finished (after a reopen) goes for approval. Rejected: the last finished stage of the phase goes back to in progress with the reason.

Progress = weights of done stages + S7 weight x closed / all build tasks (leaf tasks with stage S7), capped at the cumulative weight before the first unapproved gate. Tailoring after creation is a change request of kind `procedure_tailoring`; validated at request time (required stage, allowed merge, stage done -> 422) and applied in the approval decision's transaction.

## Approval engine
Versioned templates with sequential and parallel steps (all / any / quorum), conditional steps by threshold, assignee resolution (person, scoped role, reporting line, exception owner), delegation, escalation. Request states: Pending, Approved, Rejected, Changes Requested, Cancelled, Superseded. One decision per approver per step; decision + resource transition + outbox event commit together.

## Content lifecycle
Draft, In Production, In Review, Changes Requested, Approved, Scheduled, Publishing, Published, Failed, Cancelled. A material edit invalidates schedules for the previous version. Per-target job status is tracked separately; uncertain sends move to Reconciliation Required.

## Timesheets
Draft -> Submitted (frozen revision, approval engine) -> Changes Requested -> Approved (locked; corrections via workflow) -> Exported.

## Invitations (Phase 1)
Created for org + email + role -> email sent -> accepted once by matching authenticated email -> membership created and audited. Expired or reused tokens are rejected.

## Automation
Workflow -> immutable version -> run -> actions, with idempotency keys, bounded retries, failed-run queue, audited replay, depth/volume limits. Engine rules (task 4.1) follow.

Task 4.1. Code: `apps/api/src/modules/automation` (engine, actions, outbound client),
`apps/api/src/modules/webhooks` (incoming hooks), `apps/worker/src/automation` (timers). Configuration and
activation notes are in [integrations.md](integrations.md).

### Lifecycle

- A workflow has an editable draft. Publishing freezes the draft as an immutable `workflow_versions` row and records
  the publisher as the run identity.
- A run pins the version that was current when it was recorded. Publishing a new version never changes a run
  that already exists.
- Triggers:
  - Domain events: an `AFTER INSERT` trigger on `outbox_events` records the run in the same transaction as the
    business change.
  - Timers: the worker fires `schedule` (cron, UTC) and `at` triggers. The database is the source of truth.
  - Incoming webhooks.
- The API runner claims due runs with `FOR UPDATE SKIP LOCKED` and a lease, so any number of API instances can run.

### Safe-execution limits (`ENGINE_LIMITS`, `engine/guards.ts`)

| Limit | Value | Effect |
|---|---|---|
| `maxDepth` | 5 | A run caused by an automation is one level deeper than its parent. Deeper runs are `blocked` with `DEPTH_EXCEEDED`. |
| Chain | n/a | A workflow that appears in its own chain (A -> A, A -> B -> A) is `blocked` with `LOOP_DETECTED`. |
| `maxRunsPerMinute` | 30 | Runs one workflow may start per minute. Decided atomically at claim time under a per-workflow advisory lock. Runs above the limit are `blocked` with `RATE_LIMITED`. |
| `maxIntakePerMinute` | about 60 | Runs one workflow may record per minute from events and webhooks. This is a soft bound: concurrent transactions are not serialized, and execution stays hard-capped by `maxRunsPerMinute`. Triggers beyond the cap are not recorded as runs. They are counted on ONE marker run per workflow and minute (trigger type `intake_capped`), which is `blocked` with `INTAKE_CAPPED`, appears in the failed-run queue with the dropped count, cannot be replayed, and is reported as `plan_automation_runs_total{status="intake_capped"}`. |
| `runTimeLimitMs` / `stepTimeoutMs` | 60 s / 30 s | Time budget of one attempt and of one step. |
| `maxAttempts` | 3 | Attempts before a run lands in the failed-run queue. Backoff is exponential from 30 s, capped at 15 min. |

Blocked, failed and cancelled runs appear in the failed-run queue. Only the audited replay action
(`automation.replay`) runs them again.

### Run identity and entitlements

Before every step, the engine checks the following again from the database:

- the organization's `automation` feature flag (`FeatureFlagsService`, task 4.6a). With the flag off, every
  `/automation` route answers 404 `FEATURE_DISABLED`, the organization's public webhooks answer exactly like an
  unknown hook (plain 404 `NOT_FOUND`, no feature oracle), a running run stops before its
  next step as `blocked FEATURE_DISABLED`, and the worker records no timer runs (schedules still advance);
- the active organization and the active membership;
- the identity's current grants, including `automation.manage`;
- the action's own required permission.

The services that actions call then check resource scope (project, task, report) exactly as for an interactive
request. A denial fails the step with a sanitized error.

A replay runs as the workflow's current run identity, with the original run's pinned version. The identity is
checked again as above, so a replay never runs with more access than the current publisher has.

Webhook payload values can fill action inputs through `{{trigger.payload.*}}` placeholders. Anyone who holds a hook
secret can therefore make the workflow act, with the run identity's reach, on any resource inside the organization
that the identity can reach. Treat hook secrets like credentials of the publisher.

### Idempotency

- Per trigger: `workflow_runs (workflow_id, trigger_key)` is unique. Trigger keys are `event:<id>`,
  `timer:<instant>` and `webhook:<hook>:<delivery>`.
- Per step: the key is `<idempotency root>:<step index>`, the same across retries and replays. A step that succeeded
  under its key never runs again. The partial unique index `workflow_actions_done_key` enforces this.
- Effects that are not idempotent by themselves are sealed. `task.create` and `report.export` mark the step
  `succeeded` inside the transaction that creates the task or the export job, through `ActionContext.seal`. The
  following cases therefore never repeat the effect:
  - a step that times out but commits later;
  - an error after the commit, such as a lost connection;
  - a concurrent attempt after a lease expired. A second seal of the same key violates the index and rolls its own
    effect back.
- `notification.send` seals as well, in its own transaction, and also uses a notification dedup key.
- `task.transition` is idempotent by itself: a task that is already in the target state is left unchanged, and
  `expectedVersion` refuses a stale transition.
- `approval.request` relies on the approval engine's duplicate rule. A duplicate counts as success.
- `http.request` cannot be transactional. Each request carries the step key as `X-Plan-Delivery`, and receivers
  must deduplicate on it.

### Signatures

Incoming hooks and outgoing requests use the same scheme:

```
X-Plan-Timestamp: <unix seconds>
X-Plan-Delivery:  <delivery id, [A-Za-z0-9._:-]{1,128}>
X-Plan-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<delivery id>.<raw body>")>
```

- The delivery id is signed. A captured request cannot be replayed under a new delivery id, and the receiver
  processes each delivery id only once.
- The receiver checks the signature over the raw bytes before parsing, then the 300 s timestamp window.
- Only a holder of the secret can learn that a hook exists. Each of these answers the same `404 NOT_FOUND`:
  - an unknown hook;
  - a disabled hook;
  - another organization's hook;
  - a malformed id;
  - a missing or wrong signature;
  - a hook secret that cannot be opened.
- A valid signature with a stale timestamp answers `401 WEBHOOK_TIMESTAMP_STALE`.
- Without `AUTOMATION_SECRET_KEYS` in production, every hook id answers 503, whether the hook exists or not.
- When every workflow bound to the hook is over its intake cap, the delivery answers `429 WEBHOOK_INTAKE_CAPPED`
  with `Retry-After`. No receipt is stored, so the sender can retry the same delivery id. When only some workflows
  are capped, the delivery is accepted, and `runs` counts the workflows that started.
- `/api/v1/webhooks/*` is limited per client address (`WEBHOOK_RATE_LIMIT_PER_MINUTE`, default 300). Excess
  requests get 429 `RATE_LIMITED`. The client address is the socket address. A forwarded address
  (`x-plan-client-ip`) is trusted only together with the internal proxy secret (`INTERNAL_PROXY_SECRET`), and
  `X-Forwarded-For` is never read.

### Loop prevention across HTTP

Events that an automation writes carry the run's correlation id (`wfr-...`). The intake records the parent, the
chain and the depth from it.

Outbound requests carry the same information as a marker that only the platform can mint:

```
X-Plan-Chain: v1.<run correlation id>.<hex HMAC-SHA256(platform chain key, "<organization id>.<correlation id>")>
```

- The chain key is derived from `AUTOMATION_SECRET_KEYS`.
- When a request comes back to one of the organization's own hooks with a valid marker, the new run continues the
  sender's chain. This covers a request sent directly and one sent through a relay that forwards the header. A
  webhook workflow that calls itself is then blocked as `LOOP_DETECTED`.
- A marker that is invalid, tampered or from another organization is ignored.
- A relay that strips the header starts a fresh chain. The volume limits above still bound such a loop.

### Outbound HTTP (SSRF guard)

- Only administrator-approved destinations (`integration.manage`) are allowed.
- The URL must be https and must not carry credentials.
- Every resolved address must be public. The guard refuses these ranges:
  - loopback, private, CGNAT and link-local, including the cloud metadata address;
  - multicast, reserved and documentation ranges;
  - unique-local addresses;
  - 6to4 and NAT64, including the `64:ff9b:1::/48` local-use prefix.
- The connection is pinned to the vetted address.
- Redirects are refused.
- Request and response bodies are limited to 64 KB each, and the request has a timeout.

### Builder UI (task 4.2)

Code: `apps/web/src/app/(shell)/automation`, `apps/web/src/components/automation`, `apps/web/src/lib/api/automation.ts`.
Every screen sits behind the `automation` flag (404 when off) and the sidebar entry needs `automation.read` or
`automation.manage`.

- `/automation`: the workflows, filtered by name and state (`?q=&state=`), and the incoming webhook hooks. A hook
  secret is shown once, when the hook is created or rotated. Rotation asks for confirmation.
- `/automation/new`, then `/automation/<id>`: the builder.
  - A React Flow canvas shows trigger -> conditions -> actions. Dragging a condition or an action reorders it within
    its group.
  - The ordered step list next to it does the same with the keyboard: add, move up or down, remove.
  - The side panel form of an action is generated from its input JSON Schema. `GET /automation/actions` returns it
    as `inputSchema`.
  - Save stores the draft. Validate and Publish ask the API. Publishing shows the new version. Enable and disable
    work after the first publish.
- `/automation/<id>/runs` (status filter in the URL) and `/automation/<id>/runs/<runId>`: run history and one run.
  A run shows its definition version, the identity it ran as, its trigger, timestamps, retry count, each step's
  outcome per attempt, and sanitized errors.
- `/automation/failed`: the failed-run queue. Replay needs `automation.replay` and a confirmation. Intake-cap markers
  are never offered for replay.
