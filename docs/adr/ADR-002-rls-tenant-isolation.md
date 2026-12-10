# ADR-002: Row-level security for tenant isolation

Status: Accepted. Date: 2026-12-10.

## Context
Organizations are tenants sharing one database. Application-level checks alone are one bug away from a cross-tenant leak.

## Decision
- Every tenant-owned table has `organization_id` and organization-aware composite foreign keys.
- RLS enabled with `FORCE ROW LEVEL SECURITY`; policies compare `organization_id` to `current_setting('app.org_id', true)`; missing context yields no rows.
- Two roles: `plan_migrator` (owner, migrations/admin) and `plan_app` (runtime, no BYPASSRLS, no table ownership).
- Context set per transaction with `SET LOCAL app.org_id` (and `app.user_id`) by a Prisma extension, so pooled connections cannot carry context.
- The API still verifies membership and scoped permissions; RLS is defense in depth, not the only control.
- Global tables (`users`, `permissions`) are kept separate from tenant tables.

## Consequences
Every query path needs a transaction with context, including workers. Tests must cover reads/writes per table, missing context, connection reuse, and direct runtime-role behavior. Small overhead per transaction.
