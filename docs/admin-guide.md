# Administrator Guide

Status: Phase 1 draft; operations chapters completed in task 4.12.

## Organization owner
- Configure organization settings: branding, locale, time zone, work schedules, holidays, access policies.
- Manage departments, teams, members, and roles under `/organization/*`.
- Invite members (single-use, expiring, bound to org + email) and assign roles with scope.
- The last active owner cannot be removed; owner transfer requires an active successor.
- Role grants, revocations, and changes are written to the audit log.

## Platform operator
- Provision tenants and keep services healthy (`/health`, `/ready`).
- Run migrations with the migration role only; the runtime role must not have BYPASSRLS.
- Manage secrets, backups, and identity configuration; see `deployment.md` and `security.md`.
- Support access to a tenant must be explicitly granted, time-limited, scoped, and audited.

## Integrations
Integration state and capability matrix are shown in `/admin/integrations` (Phase 4). Activation steps per item: `integrations.md`.
