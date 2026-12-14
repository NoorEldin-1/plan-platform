# Administrator Guide

Status: Phase 1 draft; operations chapters completed in task 4.12.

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
Integration state and capability matrix are shown in `/admin/integrations` (Phase 4). Activation steps per item: `integrations.md`.

## Legal holds

An administrator with the `legal_hold.manage` permission (Owner by default) opens **Admin > Legal holds** to freeze one project or one person's data. While a hold is active:

- the project cannot have its tasks, comments, members, phases, milestones or deliverables deleted, and the person's membership and comments cannot be removed or deleted (the API answers 409 `LEGAL_HOLD_ACTIVE`);
- the worker's retention purge skips the held person's stored AI prompts and outputs.

Releasing a hold needs a reason and lifts the block; the hold stays in the list as history. Placing and releasing are recorded in the audit log (`legal_hold.place`, `legal_hold.release`). A legal hold overrides the retention settings. Archiving a project is not a deletion and is not blocked.
