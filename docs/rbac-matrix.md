# RBAC Matrix

Roles are editable collections of permissions (spec p.3). The package `@plan/permissions` (task 1.8) is authoritative: the table below is generated from its default role definitions, and a test fails if this document drifts from the code. To change a default role, edit `packages/permissions/src/roles.ts` and regenerate the table with `renderRbacMatrixMarkdown()`.

## Model

- A grant is `role + scopeType + scopeId`. Scope types, broadest to narrowest: organization, workspace, department, project, resource.
- A grant applies to a resource when the grant's scope node is the organization or appears in the resource's ancestry chain (workspace, department, project, resource). A grant never applies to a broader or sibling scope.
- Deny by default. A membership that is not `active` (suspended, removed, invited) is denied everything. Resources of another organization are always denied.
- Each permission has a narrowest effective scope in the catalog. A grant scoped narrower than that is ignored for that permission (for example `org.manage`, `role.manage`, `audit.read` only work on organization-scoped grants).
- Delegation (`canGrant`): a granter needs `role.grant` (or `client.manage_access` for client roles) at the target scope, must hold every permission of the role at that target, and can never grant at a scope broader than their own. Editing a role definition (`role.manage`) is limited the same way.
- Giving roles to people is for organization owners, on the members page and in invitations alike. Others who hold `member.invite` can invite into Employee only (and people who lead a project can invite clients to it). Department Manager keeps `role.grant` because the delegation rule above asks for it when an employee is invited.
- Tenant support access is no membership (`membershipType: support`): it gets the granted read permissions, and routes without a permission answer 403 unless they are marked `@SupportReadable()`.
- Platform administrator is a deployment role outside tenants and is not part of this matrix. Tenant support access is time-limited (grant `expiresAt`), scoped, and audited.

## Default roles

Legend: `Y` = granted within the grant's scope, `P` = granted only on resources the user participates in (assignee, owner, reviewer; `participantIds` in the resource context), `-` = not granted.

Where each default role can be granted (`grantableScopes`): Owner - organization. Executive - organization, workspace. Department Manager - department. Project Manager - project. Team Lead / QA - department, project. Employee - department, project. Marketing Manager - workspace, department. Creator / Designer - workspace, department, project. Publisher - workspace, department, project. Client / Guest - project, resource.

<!-- rbac-matrix:begin (generated from @plan/permissions) -->
| Permission | Owner | Executive | Department Manager | Project Manager | Team Lead / QA Reviewer | Employee | Marketing Manager | Creator / Designer | Publisher | Client / Guest |
|---|---|---|---|---|---|---|---|---|---|---|
| `org.manage` | Y | - | - | - | - | - | - | - | - | - |
| `org.transfer_ownership` | Y | - | - | - | - | - | - | - | - | - |
| `admin.settings` | Y | - | - | - | - | - | - | - | - | - |
| `integration.manage` | Y | - | - | - | - | - | - | - | - | - |
| `workspace.manage` | Y | - | - | - | - | - | - | - | - | - |
| `department.manage` | Y | - | Y | - | - | - | - | - | - | - |
| `team.manage` | Y | - | Y | - | - | - | - | - | - | - |
| `member.read` | Y | Y | Y | - | - | - | - | - | - | - |
| `member.invite` | Y | - | Y | - | - | - | - | - | - | - |
| `member.manage` | Y | - | Y | - | - | - | - | - | - | - |
| `member.suspend` | Y | - | - | - | - | - | - | - | - | - |
| `role.manage` | Y | - | - | - | - | - | - | - | - | - |
| `role.grant` | Y | - | Y | Y | - | - | - | - | - | - |
| `audit.read` | Y | - | - | - | - | - | - | - | - | - |
| `audit.export` | Y | - | - | - | - | - | - | - | - | - |
| `project.read` | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| `project.create` | Y | - | Y | - | - | - | - | - | - | - |
| `project.update` | Y | - | Y | Y | - | - | - | - | - | - |
| `project.archive` | Y | - | Y | - | - | - | - | - | - | - |
| `project.manage_members` | Y | - | Y | Y | - | - | - | - | - | - |
| `project.manage_budget` | Y | - | Y | Y | - | - | - | - | - | - |
| `project.deliver` | Y | - | Y | Y | - | - | - | - | - | - |
| `task.read` | Y | Y | Y | Y | Y | Y | Y | Y | Y | - |
| `task.create` | Y | - | Y | Y | Y | - | Y | - | - | - |
| `task.update` | Y | - | Y | Y | Y | P | Y | P | - | - |
| `task.assign` | Y | - | Y | Y | Y | - | Y | - | - | - |
| `task.transition` | Y | - | Y | Y | Y | P | - | P | - | - |
| `task.submit` | Y | - | Y | Y | Y | P | - | P | - | - |
| `task.review` | Y | - | Y | - | Y | - | - | - | - | - |
| `task.delete` | Y | - | - | - | - | - | - | - | - | - |
| `comment.create` | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| `file.read` | Y | Y | Y | Y | Y | Y | Y | Y | Y | Y |
| `file.upload` | Y | - | Y | Y | Y | Y | Y | Y | - | - |
| `file.delete` | Y | - | - | - | - | - | - | - | - | - |
| `approval.read` | Y | Y | Y | Y | Y | P | Y | - | - | Y |
| `approval.request` | Y | - | Y | Y | Y | - | Y | - | - | - |
| `approval.decide` | Y | Y | Y | Y | Y | - | Y | - | - | Y |
| `approval.delegate` | Y | - | Y | - | - | - | - | - | - | - |
| `approval.manage_templates` | Y | - | - | - | - | - | - | - | - | - |
| `social.read` | Y | Y | - | - | - | - | Y | Y | Y | - |
| `social.create_content` | Y | - | - | - | - | - | Y | Y | - | - |
| `social.manage_brand` | Y | - | - | - | - | - | Y | - | - | - |
| `social.manage_campaign` | Y | - | - | - | - | - | Y | - | - | - |
| `social.schedule` | Y | - | - | - | - | - | - | - | Y | - |
| `social.publish` | Y | - | - | - | - | - | - | - | Y | - |
| `social.connect_account` | Y | - | - | - | - | - | Y | - | - | - |
| `social.read_analytics` | Y | Y | - | - | - | - | Y | - | Y | - |
| `timesheet.log` | Y | - | Y | Y | Y | Y | Y | Y | Y | - |
| `timesheet.submit` | Y | - | Y | Y | Y | Y | Y | Y | Y | - |
| `timesheet.read` | Y | - | Y | Y | - | - | - | - | - | - |
| `timesheet.approve` | Y | - | Y | Y | - | - | - | - | - | - |
| `timesheet.export` | Y | - | - | - | - | - | - | - | - | - |
| `workload.read` | Y | Y | Y | Y | Y | - | - | - | - | - |
| `workload.manage` | Y | - | Y | Y | - | - | - | - | - | - |
| `daily_report.submit` | Y | - | Y | Y | Y | Y | Y | Y | Y | - |
| `daily_report.read` | Y | - | Y | Y | Y | - | Y | - | - | - |
| `report.read` | Y | Y | Y | Y | - | - | Y | - | - | - |
| `report.export` | Y | Y | - | - | - | - | - | - | - | - |
| `goal.read` | Y | Y | Y | - | - | - | - | - | - | - |
| `goal.manage` | Y | Y | - | - | - | - | - | - | - | - |
| `knowledge.read` | Y | Y | Y | - | - | - | Y | - | - | - |
| `knowledge.manage` | Y | - | - | - | - | - | - | - | - | - |
| `procedure.read` | Y | Y | Y | Y | Y | Y | Y | Y | Y | - |
| `procedure.manage` | Y | - | - | - | - | - | - | - | - | - |
| `project_stage.update` | Y | - | Y | Y | Y | Y | Y | Y | - | - |
| `project_profile.manage` | Y | - | Y | Y | - | - | - | - | - | - |
| `project_secret.reveal` | Y | - | Y | Y | - | - | - | - | - | - |
| `client.portal_access` | - | - | - | - | - | - | - | - | - | Y |
| `client.manage_access` | Y | - | - | Y | - | - | - | - | - | - |
| `automation.manage` | Y | - | - | - | - | - | - | - | - | - |
| `automation.read` | Y | - | - | - | - | - | - | - | - | - |
| `automation.replay` | Y | - | - | - | - | - | - | - | - | - |
| `ai.use` | Y | Y | Y | Y | Y | Y | Y | Y | - | - |
| `ai.manage_policy` | Y | - | - | - | - | - | - | - | - | - |
| `settings.manage` | Y | - | - | - | - | - | - | - | - | - |
| `support_access.manage` | Y | - | - | - | - | - | - | - | - | - |
| `legal_hold.manage` | Y | - | - | - | - | - | - | - | - | - |
<!-- rbac-matrix:end -->

## Rules

- The Owner holds every staff permission (including `social.publish`, `approval.decide` and `report.export`) because delegation is limited to permissions the granter holds. Separation of duties (for example a submitter approving their own request) is a workflow rule enforced by the approval engine, not by RBAC.
- Client / Guest memberships are external. They can never exercise an internal permission, whatever role they are given. Client roles only take effect at project or resource scope and only carry client-safe permissions (`project.read`, `file.read`, `comment.create`, `approval.read`, `approval.decide`, `client.portal_access`). A client decides only the approval steps the engine assigns to them.
- Delegation only within the grantor's own grantable scope and permissions.
- The last active owner cannot be removed, suspended or demoted; owner transfer needs an active internal successor in the same organization.
- Executive access is read and approve oriented: reports, exports and escalation approvals, but no administration.
- Export roles (`report.export`, `audit.export`, `timesheet.export`) are a pending business decision (R8); the defaults above are the starting point.
