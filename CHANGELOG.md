# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Master plan (`PLAN.md`), Phase 1 sub-plan, and the developer specification copy.
- Frontend design reference (`design/reference/plan-reference.html`).
- Documentation skeleton: PRD, architecture, ERD, RBAC matrix, workflows, design system, security, deployment, testing, integrations, license review, user and admin guides.
- ADR-001 to ADR-005 (stack, RLS tenant isolation, outbox + BullMQ, Keycloak OIDC, reference project license policy).
- Phase 1 foundation (tasks 1.1 to 1.12):
  - Tenant isolation: PostgreSQL row level security with `FORCE ROW LEVEL SECURITY`, a restricted runtime role and a separate migration role; append-only audit log and transactional outbox.
  - Sign-in through Keycloak (OIDC, authorization code with PKCE), secure session cookies and CSRF protection; the API verifies issuer, audience, signature and expiry and resolves the membership on every request.
  - Multiple organizations per person with an organization switcher; suspension or removal revokes access on the next request.
  - Organization, department, team and member management, with last-owner protection and owner transfer.
  - Scoped custom roles and grants with delegation limited to the granter's own scope; grants, revocations and role changes are audited.
  - Invitations: single use, expiring, bound to the organization and the invited e-mail address, delivered by e-mail (Mailpit locally), with revoke and resend.
  - Permissions engine with a full role by permission by scope matrix, deny by default.
  - Bilingual application shell (English and Arabic with right-to-left layout), light and dark themes, accessible navigation.
  - Test kit (`@plan/testing`): two-organization fixtures, test OIDC issuer, API client and cross-tenant assertion helpers.
  - Phase 1 acceptance suite (`pnpm test:acceptance`) and demo end-to-end journey (`tests/e2e/acceptance`), traced to the specification in `docs/acceptance/phase-1.md`.
  - Audit read API: `GET /audit-logs` (cursor paginated, filterable, restricted to `audit.read`, tenant scoped), used by the acceptance demo to read back role changes.
  - Outbox dispatcher (`apps/worker`): claims due events across tenants (`FOR UPDATE SKIP LOCKED` with a lease), hands them to BullMQ on Valkey, retries with capped exponential backoff and jitter, dead-letters exhausted or permanently failing events, and delivers invitation e-mails idempotently (durable per-tenant ledger). A lost queue job or a crashed worker is recovered by the lease itself, so there is no separate reconcile loop.
  - `plan_worker` database role: the worker connects as its own role (`WORKER_DATABASE_URL`, no BYPASSRLS, not an owner). It alone may call the cross-tenant claim function `plan_outbox_claim` (revoked from `PUBLIC` and from the API's `plan_app`), and it holds only `SELECT, UPDATE` on `outbox_events` and DML on the delivery ledger (`idempotency_keys`). New functions are executable by nobody by default. Existing local databases need `pnpm dev:reset` to create the role.
  - Invitations in the web app: `/invites/:token` preview and accept page, and the "Invite member" dialog on `/organization/members` (role, scope selection for roles that need one, expiry) wired to the invitations API; e-mail addresses are normalized to lowercase at every input boundary.
  - Invitation rate limiting per real visitor: the web server forwards the visitor's address (`x-plan-client-ip`, taken from `x-forwarded-for` with `TRUSTED_PROXY_HOPS` trusted proxies) and the API honours it only on requests that also carry `INTERNAL_PROXY_SECRET`; any other caller is limited by its socket address.
  - `GET /ready` on the API checks PostgreSQL (and Valkey when `VALKEY_URL` is set) and answers 503 with the failing checks when a dependency is down.
  - Full-stack E2E (`node scripts/e2e-stack.mjs`, also the CI job): disposable Postgres, Valkey, Keycloak, SeaweedFS and Mailpit, the API, the worker and PRODUCTION builds of the web app (never `next dev`), real Keycloak sign-in, invitation e-mails read from Mailpit, zero skipped tests allowed.

### Changed
- The worker requires `WORKER_DATABASE_URL` (role `plan_worker`) instead of reusing the API's `DATABASE_URL`.
- Removed the unused `JOB_RECONCILE_INTERVAL_SECONDS` setting: stuck leases are already reclaimed by every outbox poll.
- In production an OIDC issuer must be https, except on loopback (`localhost`, `127.0.0.0/8`, `::1`), so a single-host stack with a local Keycloak can run production builds.
- Repository files are LF everywhere (`.gitattributes`) and `pnpm format:check` passes repo-wide.
