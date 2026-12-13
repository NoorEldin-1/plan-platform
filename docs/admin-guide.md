# Administrator Guide

Status: covers Phases 1 to 3 and the merged Phase 4 features; sections marked TODO are completed when their task merges.

## Organization owner
- Configure organization settings: branding, locale, time zone, work schedules, holidays, access policies.
- Manage departments, teams, members, and roles under `/organization/*`.
- Invite members and assign roles with scope (see "Invitations").
- The last active owner cannot be removed, suspended, or demoted; owner transfer requires an active successor.
- Role grants, revocations, and changes are written to the audit log.

## Members
- Suspending a member blocks their access to this organization on their very next request; reactivating restores it. Removing a member deletes the membership and its grants; history stays in the audit log.
- A member administrator cannot suspend or remove an owner, and nobody can suspend or remove themselves.
- Placement (department) controls what department-scoped managers can see.

## Roles and grants
- A role is an editable collection of permissions from the catalog (for example `project.read`, `task.assign`, `approval.decide`, `social.publish`, `report.export`, `role.manage`). The ten default roles are system roles and are read-only; create custom roles for anything else.
- A grant is a role at a scope (organization, workspace, department). Permissions are denied by default and apply only inside the grant's scope. Some permissions only make sense organization-wide (for example `role.manage`) and are ignored when granted at a narrower scope.
- Delegation is limited: you may create or edit a role only with permissions you hold, and grant a role only at a scope where you hold it and may grant it. Refused attempts are audited with outcome "denied".
- A role that is still granted, or used by a pending invitation, cannot be deleted; revoke the grants first.
- Editing a role changes access for every holder immediately. Concurrent edits are refused with a "changed by someone else" conflict; reload and retry.

## Owner transfer
Choose the successor (an active member), type the confirmation word, and optionally pick the role the previous owner keeps. The organization is never without an owner during the transfer.

## Invitations
- Invite by e-mail address, role and scope (only roles you may grant, never Owner; ownership moves only by transfer). The link is single use, bound to the organization and the address, and expires (default 7 days, configurable with `INVITATION_TTL_DAYS`, 1 to 30).
- Pending, accepted, revoked and expired invitations are listed; revoke a pending one, or resend to issue a new link (the old link stops working).
- An invitation stops being usable when the member who issued it is suspended or removed.
- Delivery: invitations are written to the outbox and e-mailed by the notification worker. Locally e-mail goes to Mailpit (`http://localhost:8025`); production needs an SMTP relay (`SMTP_*`, `EMAIL_FROM`) and `APP_URL`. The link token is sealed in the outbox with `INVITATION_SEAL_KEY` (falls back to `SESSION_SECRET`); API and worker must share it.
- Token endpoints are rate limited (`INVITE_RATE_LIMIT_PER_MINUTE`, default 30).

## Audit
Every grant, revocation, role change, member status change, invitation and ownership transfer records who did it, on what, and what changed, in an append-only log that members of the organization cannot alter. Denied attempts are recorded too. Reading and exporting the log needs `audit.read` / `audit.export` (owners by default).

## Platform operator
- Provision tenants and keep services healthy (`/health`, `/ready`).
- Run migrations with the migration role only; the runtime role must not have BYPASSRLS.
- Manage secrets, backups, and identity configuration; see `deployment.md` and `security.md`.
- Identity: users sign in through the Keycloak realm `plan`. A person's identity is matched by issuer and subject; the first sign-in of a pre-created person links by verified e-mail only. Access always comes from an active membership, never from identity alone.
- Support access to a tenant must be explicitly granted, time-limited, scoped, and audited.

## Verifying a deployment (Phase 1 gate)
Run `pnpm test:acceptance` (acceptance scenarios against a real database) and `node scripts/e2e-stack.mjs` (full browser journeys against Keycloak and Mailpit).

## Integrations
Integration state and the social capability matrix are shown in `/admin/integrations` (read from `GET /api/v1/settings/integrations`, needs `integration.manage`). Each card is active, configured, test mode or not configured; only booleans, counts and enumerations are shown, never a host, URL or secret. The named owner of each integration comes from `INTEGRATION_OWNER_<ID>` in the environment. Webhooks and destinations from the automation engine are listed when you also hold `automation.read`. Activation steps per item: `integrations.md`.

## Feature flags
- Each organization has switches for optional features: `automation`, `ai`, `ai.external_providers`, `search.meilisearch`, `studio.inbox`. Deployment defaults come from the `FEATURE_FLAG_DEFAULTS` setting (for example `ai.external_providers=false`); an organization override wins over the default.
- Read with `GET /api/v1/settings/feature-flags` and change with `PATCH /api/v1/settings/feature-flags`. Changes are audited and take effect within the cache time of the API (seconds).
- A feature that is off answers 404 `FEATURE_DISABLED` on its routes and its navigation entry is hidden. Turning a feature off never deletes its data.
- `ai.external_providers` must be on, and the AI policy must allow it, before any hosted provider is used.
- Screens: `/admin/settings` (needs `settings.manage` or `ai.manage_policy`) has organization settings (support email, digest hour, guest invitations; the digest hour and guest switch are saved but not enforced yet), one switch per feature flag with a confirmation step and a reset to the platform default, and the AI policy form with a month-to-date usage line. Changing flags needs `settings.manage`. `/admin/integrations` (needs `integration.manage`) is described under "Integrations".

## Automation
- Needs the `automation` flag and the permissions `automation.read`, `automation.manage`, `automation.replay` (Owner by default) and `integration.manage` for outbound destinations.
- Triggers: domain events, schedules (5-field cron, UTC, at least 5 minutes apart), one-time times and signed inbound webhooks. Actions include notifications, task changes and signed outbound HTTP to approved destinations. Rules and their limits: `workflows.md`.
- Every run is recorded with its steps; failed runs can be replayed. Runs are idempotent per trigger event.
- Production needs `AUTOMATION_SECRET_KEYS`; see `integrations.md` for the settings.
- TODO(4.2): the rule builder screens.

## AI policy
- Owners (permission `ai.manage_policy`) set allowed providers and models, whether hosted providers are allowed, the default model, monthly token and cost budgets, retention of prompts and outputs (default 30 days, 0 = never stored) and redaction patterns.
- The budget is a soft cap: estimates can undercount non-Latin text.
- Every request and refusal is in the audit log (`ai.request`, `ai.denied`) without prompt text. `GET /api/v1/ai/usage` shows usage and month-to-date spend.
- TODO(4.4): AI feature screens and per-feature controls.

## Monitoring and alerts
- API and worker expose `/metrics` protected by `METRICS_TOKEN`; keep it off public routes. Traces go to an OTLP endpoint when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Logs are JSON with correlation ids and redaction.
- The monitoring compose profile starts Prometheus, Alertmanager and Grafana. Alert responses are in `runbook.md`; alert route activation is in `integrations.md` (R7).

## Support access
Support access to a tenant is granted by the organization, time limited, scoped and audited; see "Platform operator" above. There is no dedicated support access screen yet; see `known-limitations.md`.

## Backup and restore
TODO(4.11): procedures and drill results. Runbook: `runbook.md`.

## Security
See `security.md` (TODO(4.8a), TODO(4.8b)).
