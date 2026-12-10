# RBAC Matrix

Roles are editable collections of permissions (spec p.3). A grant carries a scope: organization, workspace, department, project, or resource. Deny by default. The matrix below is the initial default; the permissions package (task 1.8) is authoritative and has a table-driven test for every cell.

Legend: Y = granted, S = granted within scope only (assigned/department/project/brand), - = not granted.

| Permission | Owner | Executive | Dept Mgr | Project Mgr | Team Lead/QA | Employee | Marketing Mgr | Creator/Publisher | Client/Guest |
|---|---|---|---|---|---|---|---|---|---|
| org.manage | Y | - | - | - | - | - | - | - | - |
| member.invite | Y | - | S | - | - | - | - | - | - |
| role.manage | Y | - | - | - | - | - | - | - | - |
| project.read | Y | Y | S | S | S | S | S | S | S (shared) |
| project.manage | Y | - | S | S | - | - | - | - | - |
| task.assign | Y | - | S | S | S | - | - | - | - |
| task.update | Y | - | S | S | S | S (assigned) | - | S | - |
| task.submit | - | - | - | S | S | S | - | S | - |
| approval.decide | Y | Y (if assigned) | S | S | S | - | S | - | S (client step) |
| social.manage | Y | - | - | - | - | - | S | - | - |
| social.publish | - | - | - | - | - | - | - | S (publisher) | - |
| time.log | Y | - | S | S | S | Y | S | Y | - |
| report.read | Y | Y | S | S | - | - | S | - | - |
| report.export | Y | Y | - | - | - | - | - | - | - |
| audit.read | Y | - | - | - | - | - | - | - | - |

Rules:
- Delegation only within the grantor's own grantable scope.
- The last active owner cannot be removed or demoted; owner transfer needs an active successor.
- Separation of duties: a submitter cannot approve their own request when the template says so.
- Platform administrator is a deployment role outside tenants; tenant support access is time-limited, scoped, and audited.
- Export roles (`report.export`) are a pending business decision (R8).
