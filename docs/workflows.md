# Workflows

Summaries of the core state machines. Detailed behavior: spec pp.4-9.

## Project lifecycle
Draft -> Active -> On Hold <-> Active -> Delivered -> Archived. Delivery requires designated gates (mandatory approvals, required deliverables). Archived is read-only; audit history is kept.

## Task states
Backlog -> To Do -> In Progress -> Submitted -> In Review -> (Pending Approval) -> Completed. Review or approval may return Changes Requested; the assignee resubmits a fresh revision. Any active task may become Blocked (reason + previous state recorded) or Cancelled. Every transition saves status history; writes use optimistic concurrency (`expectedVersion`, 409 on stale).

## Approval engine
Versioned templates with sequential and parallel steps (all / any / quorum), conditional steps by threshold, assignee resolution (person, scoped role, reporting line, exception owner), delegation, escalation. Request states: Pending, Approved, Rejected, Changes Requested, Cancelled, Superseded. One decision per approver per step; decision + resource transition + outbox event commit together.

## Content lifecycle
Draft, In Production, In Review, Changes Requested, Approved, Scheduled, Publishing, Published, Failed, Cancelled. A material edit invalidates schedules for the previous version. Per-target job status is tracked separately; uncertain sends move to Reconciliation Required.

## Timesheets
Draft -> Submitted (frozen revision, approval engine) -> Changes Requested -> Approved (locked; corrections via workflow) -> Exported.

## Invitations (Phase 1)
Created for org + email + role -> email sent -> accepted once by matching authenticated email -> membership created and audited. Expired or reused tokens are rejected.

## Automation
Workflow -> immutable version -> run -> actions, with idempotency keys, bounded retries, failed-run queue, audited replay, depth/volume limits.
