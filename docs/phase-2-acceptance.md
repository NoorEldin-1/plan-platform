# Phase 2 acceptance traceability

Maps every bullet of the acceptance scenarios "Project and task", "Approval engine" and the full "Organization and access" (now including WebSocket subscriptions, exports and worker jobs) to the automated test that proves it.

Abbreviations for the files below (all paths from the repository root):

- TR: `apps/api/src/modules/tasks/transitions/transitions.http.int.test.ts` (real Nest app, real PostgreSQL 16 through Testcontainers)
- DEP: `apps/api/src/modules/tasks/dependencies/dependencies.http.int.test.ts`
- PRJ: `apps/api/src/modules/projects/projects.http.int.test.ts`
- TSK: `apps/api/src/modules/tasks/tasks.http.int.test.ts`
- APR: `apps/api/src/modules/approvals/approvals.acceptance.int.test.ts` (the p.17 approval scenarios, one `describe` per phrase of the spec)
- WF: `packages/workflow-engine/src/*.test.ts` (pure engine, unit)
- RT: `apps/api/src/realtime/realtime.int.test.ts` (Socket.IO gateway, real Valkey)
- OA: `tests/acceptance/organization-access.acceptance.test.ts` (Phase 1 suite, still part of the gate)
- E2E files live in `tests/e2e/auth/` and `tests/e2e/acceptance/` and run against the real stack (Keycloak, API, worker, Postgres, Valkey, Mailpit, SeaweedFS, ClamAV) on production web builds.

How to run everything: see `docs/testing.md` (all of it runs in CI).

## Project and task

Required pass condition: "Create project, milestone, and dependent tasks. Reject dependency cycles. Submit a deliverable, request changes, resubmit a new revision, and approve. Required approval gates completion."

- Create project
  - PRJ: `creates from a built-in template: phases, milestones (clamped) and deliverables`, `creates from an organization template and lets explicit lists override the template`, `walks the whole lifecycle and audits every step`
  - E2E `projects.spec.ts` (real API): `blank project: validate, create as draft, activate`, `from a template: the plan is filled in`, `a code that is already used sends you back to fix it`
- Create milestone
  - PRJ: `phases, milestones and deliverables` > `milestones: create, update (status sets achievedAt), delete detaches deliverables`, `milestones: 422 for a phase of another project, 404 for unknown ids, 422 for bad input`
  - E2E `projects.spec.ts`: `delivery is gated by required deliverables; delivering then archiving makes it read-only` (achieves a milestone from the overview)
- Create dependent tasks
  - TSK: `creates a task with a project-unique code, defaults, audit and outbox`, `numbers concurrent creations without gaps or duplicates`
  - DEP: `adding and listing links` > `stores a link, records audit and lists it from both ends`, `flags a schedule violation when the successor starts before the predecessor is due`, `a diamond is not a cycle`
  - E2E `timeline.spec.ts`: `adding a respected link draws an arrow, lists it, and stores it`
- Reject dependency cycles
  - DEP: `rejected links` > `a self-link is 422 TASK_DEPENDENCY_SELF`, `a reverse link and a longer cycle are 422 TASK_DEPENDENCY_CYCLE with the closing path`
  - DEP: `concurrent inserts can never form a cycle` (25 racing rounds, a triangle built by three concurrent links, a burst among 7 tasks, two raw transactions: the database alone holds the line) and `the database guards links on its own`
  - TSK: subtasks cannot form a cycle either (`rejects a task as its own parent and any cycle (API, 422 TASK_PARENT_CYCLE)`, `the database itself rejects self-parents, cycles, ...`)
  - E2E `timeline.spec.ts`: `a cycle and a self-link are refused with a clear message and nothing is stored`
- Submit a deliverable
  - TR: `submitting` > `422 TASK_ACCEPTANCE_INCOMPLETE until every criterion is done; the snapshot is frozen`, `422 TASK_DELIVERABLE_REQUIRED without any file or version`, `422 TASK_SUBMISSION_ITEM_INVALID: foreign, unfinished, quarantined and other-project items are refused`
  - E2E `files.spec.ts`: `upload creates versions; each is scanned before it can be downloaded`, `a disallowed type and a malware file are refused, and never become downloadable` (real SeaweedFS and ClamAV)
- Request changes, resubmit a new revision
  - TR: `the happy journey: submit -> request changes -> resubmit -> complete` > `walks every state with history, frozen submissions, audit, outbox and notifications`, `422 TASK_REASON_REQUIRED for block, request changes, cancel, reopen and restore`, `concurrent submits create one revision, never two`
  - TR: `separation of duties in review` (the submitter of a revision never reviews it)
  - E2E `task-workflow.spec.ts` and the gate journey (below)
- Approve
  - TR: `approval policy: review passes into approval; the engine completes the task` > `approve: pending approval -> completed with the approval trail in the history`, `submit -> request changes -> resubmit -> approve, across two approval requests`, `reject: the task returns to changes requested with the rejection reason`
  - E2E `approvals.spec.ts` flows 1 to 4 and the gate journey
- Required approval gates completion
  - TR: same test as above asserts `complete` is not offered and `completed` is refused with `422 TASK_APPROVAL_REQUIRED` while a policy exists; `a named approver without any approval template fails closed (422), and no policy means the review completes`; `a task can only enter approval through its review: a direct approval request is vetoed`; `a stale revision never releases work`
  - TR: `material edits after approval open a new revision` (an approved task edited afterwards returns to review)
  - Project-level gate: PRJ `delivery is blocked (422) while a required deliverable is outstanding, optional ones do not block`; E2E `projects.spec.ts` `delivery is gated by required deliverables`
- The whole sentence as one journey in a browser
  - E2E `tests/e2e/acceptance/mvp-journey.spec.ts` (new in 2.14): the owner invites a person from the members page, the person signs in through Keycloak and accepts, the owner assigns the task, they submit revision 1, the reviewer requests changes (reason mandatory), they resubmit revision 2, the reviewer passes it into approval and the approver approves; the task ends `completed` with the exact history `submit, claim_review, request_changes, submit, claim_review, pass_review, approve`. Four runs: English desktop, Arabic (RTL) desktop, English 390px phone, Arabic 390px phone. At every move the person concerned receives the notification live (the notification centre is open before the move and never reloaded), the approver is e-mailed, the audit page names the people (not truncated ids), and the phone runs have no horizontal overflow.

## Approval engine

Required pass condition: "Exercise sequential, parallel, conditional, and delegated paths. Test escalation, rejection reasons, stale revisions, policy changes, duplicate submissions, and concurrent decisions."

All in APR (one `describe` per phrase of the spec), with the pure rules in WF and the HTTP surface in `approvals.http.int.test.ts`:

- Sequential: `p.17 sequential path: department manager -> finance -> CEO` (routes in order, records eligible approvers at activation and every decision)
- Parallel: `p.17 parallel paths` (all, any, quorum N of M)
- Conditional: `p.17 conditional path: finance/executive only above the limit` (exact decimal thresholds, the skip is recorded)
- Delegated: `p.17 delegated path`; WF `delegation.test.ts`; `approvals.separation.int.test.ts` (a delegate cannot decide the submitter's own request, not even through a delegation chain)
- Escalation: `p.17 escalation keeps the decision pending` (reminder, one escalation, the escalation approver is added, nobody is auto-approved) and the worker side `apps/worker/src/approval-timers.int.test.ts` (`sends the reminder once, then escalates once`, `two workers scanning at the same time fire every timer exactly once`)
- Rejection reasons: `p.17 rejection reasons` (a reason is required to reject or request changes; either is final)
- Stale revisions: `p.17 stale revisions` (a newer revision supersedes the pending request; old approvals cannot release work) and E2E `approvals.spec.ts` `stale revision: deciding on a request that was replaced is refused and explained`
- Policy changes: `p.17 policy changes` (a new template version applies to new requests only; running requests keep their frozen rules)
- Duplicate submissions: `p.17 duplicate submissions` (the same revision cannot be submitted twice, concurrently or later)
- Concurrent decisions: `p.17 concurrent decisions` (identical decisions, an `any` group race, parallel `all`, a decision racing a cancellation); and the task side TR `concurrency: exactly one writer wins` > `an approver and a canceller racing: one outcome, no deadlock, no 500`
- Self-approval rule (carried from Phase 1): `p.17 separation of duties and authority` > `the submitter cannot decide their own request, even if listed or holding the permission`; E2E `approvals.spec.ts` `flow 1/4: owner submits revision 1; the submitter cannot decide`; the configured rule is the template's `separationOfDuties` flag, exercised with `true` in the gate journey.

## Organization and access

Required pass condition: "Create two organizations, invite members, and exercise distinct roles. Direct API requests, exports, WebSocket subscriptions, and worker jobs cannot access the other organization's resources."

The Phase 1 mapping (two organizations, invitations, distinct roles, direct API requests, the database layer under the worker) is unchanged and still green (the Phase 1 acceptance suite). What the Phase 2 gate adds:

- Direct API requests against every Phase 2 resource (404 or 403, never data, and nothing changed): each module's own `cross-tenant isolation` block: PRJ `cross-tenant isolation`; TR `cross-tenant`; TSK and DEP `cross-tenant isolation`; `approvals.http.int.test.ts` `cross-tenant isolation`; `files.http.int.test.ts` `cross-tenant: another organization can neither see, complete, list, download nor upload`; notifications (`another organization never sees a notification, even for a user that is a member of both`); sprints, risks, change requests, budgets, saved views and dashboards (`cross-tenant`, `dashboards.http.int.test.ts`). The row-level guarantee under all of them: `packages/database/src/rls-isolation.int.test.ts`, `roles-and-grants.int.test.ts`, `approvals.int.test.ts`, `projects.int.test.ts` (every new table: `org_id`, RLS, explicit grants, cross-tenant read and write attempts).
- Exports: the only export is the audit CSV. `apps/api/src/modules/audit/audit.export.int.test.ts`: `403 for another organization owner and for a department-scoped grant`, `returns a CSV attachment with a header, only this tenant, filters applied`, `is itself audited, before data is returned, with the filters used`, `neutralises formula injection ... and redacts secrets`. `audit.http.int.test.ts` `names actors who are members of this organization only; a foreign or removed actor stays an id` (new in 2.14: the display name added to the audit table never leaks a person of another organization). E2E `audit-workspace.spec.ts` `owner filters the log, sees redacted details, exports CSV and the export is audited` and `an employee has no audit entry in the sidebar, no page and no export`.
- WebSocket subscriptions: RT `handshake authentication` (`rejects a user asking for ANOTHER organization's socket (not a member there)`, `rejects a suspended member`), `tenant isolation of rooms and events` (`a user can never join a room of another organization: raw room names, foreign ids and tricks all fail`, `a resource subscription is bound to the socket's own organization, even for an id that exists elsewhere`, `events published by ANOTHER process on the Valkey channel reach the right room; garbage is dropped`), `connection lifecycle` (suspension and token expiry end the socket); TR `tasks as comment, file and realtime resources` > `realtime: only people who may read the task can subscribe (no existence oracle)`. E2E `notifications.spec.ts` `organization isolation: another organization never sees it, and cannot join its realtime rooms` (real handshake with the other organization's id: `FORBIDDEN`; a forged token: `UNAUTHENTICATED`), and the gate journey (live delivery to the right person only).
- Worker jobs:
  - `apps/worker/src/approval-timers.int.test.ts`: `handles several tenants in one scan, each under its own tenant context`; `what the worker role can and cannot do` (it cannot approve, reject, decide, write outbox events or audit rows directly, nor read members beyond the directory columns); `the emit function refuses a foreign tenant, other event types and an unknown request`.
  - `apps/worker/src/notification.int.test.ts` `tenant isolation`: `a recipient that is not a member of the event's organization gets nothing`, `RLS: nobody reads another user's inbox, and another organization sees nothing even with the right user id`.
  - `apps/worker/src/file-scan.int.test.ts` `tenant isolation: an event of organization B naming a file of organization A reads, scans and changes nothing of A's` (new in 2.14), plus `scans clean and infected files delivered by the outbox, as plan_worker`.
  - `apps/worker/src/outbox.int.test.ts` and `packages/database/src/outbox-claim.int.test.ts` (claim semantics, narrow ACL), OA `worker jobs and exports run on the same tenant boundary (database layer)` (Phase 1).
  - Full stack: E2E `worker-ready.spec.ts` (the worker is ready only with PostgreSQL, Valkey, the S3 object store and ClamAV all answering) and every journey runs through the real worker.

## Carry-overs closed by this gate

- Projects E2E on the real API: `tests/e2e/auth/projects.spec.ts` (13 tests; the dev-tools mock spec `tests/e2e/projects/projects.spec.ts` stays as the mobile and visual regression layer). It found and fixed two defects: organization-defined project templates could never be chosen in the wizard (they are now addressed by id), and "Clear filters" left the old search text in the box.
- Worker `/ready` including S3 and ClamAV on the full stack: `scripts/e2e-stack.mjs` now provides the storage and virus-scanner settings (it previously started an API that refused to boot without them), fails the run when `/ready` does not probe `database`, `valkey`, `object-store` and `virus-scanner`, and E2E `worker-ready.spec.ts` asserts all four are `ok`.
- Contrast: every text token (muted, green, amber, red, blue, teal; dark-theme muted) is at least 4.5:1 on every surface and tint in `packages/ui/src/styles/tokens.css` and in `design/reference/plan-reference.html`; `packages/ui/src/tokens.contrast.test.ts` enforces it for both files and that the two agree. The workaround that darkened muted text inside approval cards was removed.
- ERD and API reference: `docs/erd.md` (generated from `schema.prisma` by `scripts/erd.mjs`, 52 tables) and `docs/api/openapi.json` (OpenAPI 3.1, generated from the controllers by `scripts/openapi.mjs`: every route, path parameter, required permission and request schema); both are guarded by drift tests that fail when they fall behind (`packages/database/src/erd.drift.test.ts`, `apps/api/src/openapi.drift.test.ts`).
- Audit table shows actor display names: the list endpoint resolves names through memberships of the caller's own organization only (tenant context, display name only, never e-mail), a removed or foreign actor stays an id, exports are unchanged.
- Budget link on the project overview only for people holding `project.manage_budget` or `report.read`.
- Found by the journey and fixed: a person whose role is held only at department scope (exactly what the invitation dialog produces for an Employee) saw "No access" on every page, because the web UI gated pages on organization-wide permissions only. `GET /me` now also reports `scopedPermissions` (permissions held at a narrower scope); the web uses them for coarse page gating only, every request is still authorized by the API at the exact scope (`org-access.http.int.test.ts` `GET /me: permissions held only at a narrower scope`).
