# Operations Runbook

Status: skeleton for v1.0.0. Sections marked TODO are filled by the named task. Replace host and path examples with your own values.

## First checks for any incident

1. `GET /health` (process alive) and `GET /ready` (Postgres, Valkey, and for the worker also S3 and ClamAV). A 503 lists the failing checks.
2. Find the correlation id of the failing request in the response header or the log line, then follow it through API and worker logs (JSON, one id per request, secrets redacted).
3. Open the Grafana dashboards and the active alerts (see "Alerts" below).
4. Check recent deploys and feature flag changes; both are audited.

## Alerts and first response

The rules live in `infrastructure/monitoring/prometheus/rules/plan.rules.yml`.

- PlanTargetDown: a scrape target is unreachable. Check the process, the container and the metrics token.
- PlanApiHighErrorRate: 5xx ratio is high. Look at logs by correlation id, check `/ready`, then the latest deploy.
- PlanQueueBacklogAge: jobs are waiting too long. Check the worker is running and Valkey is healthy; the outbox lease recovers crashed claims by itself.
- PlanPublishingJobsStalled: scheduled publishing is stuck. Check provider status and token health; do not resend manually before the job state is reconciled.
- PlanMetricsSamplingFailing: the metrics sampler cannot read the database. Check database connectivity and the runtime role.
- PlanSocialTokenFailures: provider tokens are failing. Reconnect the affected accounts in Studio.
- PlanBackupTooOld and PlanBackupNeverRan: the backup job did not report. Check the backup container logs, the destination credentials and the free space, then run the job once by hand; procedure in `infrastructure/backup/README.md`.

## Common situations

- User cannot see a page: confirm role and scope in the RBAC matrix, then the organization feature flag. A flagged feature that is off answers 404 `FEATURE_DISABLED` and its navigation entry is hidden.
- Invitation e-mail not received: check the outbox and the delivery ledger for the invitation event, then SMTP settings. Resend creates a new link.
- AI returns 503 `AI_UNAVAILABLE`: provider down or circuit open (cooldown 30 s by default). Check provider settings and the audit log for `ai.denied` and `ai.request` outcomes. HTTP 429 `AI_BUDGET_EXCEEDED` means the monthly budget is used; raise it in the tenant policy.
- Automation run failed or stuck: open the run in the automation run history, read the step error, fix the rule or destination, then replay (permission `automation.replay`). Inbound webhook rejected: check the signature, the timestamp (300 s tolerance) and that the hook secret matches; wrong signatures and unknown hooks both answer 404.
- File stays unusable: ClamAV is down or its signatures are stale; files are quarantined, never served unscanned.

## Backup, restore and recovery order

Contents, schedule, restore order and verification: `infrastructure/backup/README.md`. Always restore into a scratch environment first with `restore.sh --verify-only`.

The order that applies already: restore identity (Keycloak realm and database), then PostgreSQL, then object storage, then start the API, then the worker, then web. Run the migration step before starting the application. Re-enable alerts and run the smoke test.

## Rollback

- Application only: redeploy the previous images. Safe while no irreversible migration has run.
- With a schema change: follow the migration notes of the release. `scripts/deploy/rollback.sh [<tag>]` puts the previous images back and re-runs the smoke tests; it never touches the schema. A release with an irreversible (contract) migration says so in its notes and is recovered from the pre-deploy backup instead (`deployment.md`).

## Security incidents

Incident response: contain first (suspend the member, revoke the grant or turn the feature flag off), then read the audit log. Key rotation for tokens and automation secrets: `security.md` (Token encryption key rotation). Sessions: suspending a member or removing them ends their access on the next request; for a global revocation rotate the session secret in the identity provider.
