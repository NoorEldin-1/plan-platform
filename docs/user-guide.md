# User Guide

Status: covers Phases 1 to 3 and the merged Phase 4 features. Arabic version: `user-guide.ar.md`. Sections marked TODO are completed when their task merges.

## Signing in
1. Open the web app. You land on the sign-in page; choose Continue with SSO.
2. Sign in at the identity provider (Keycloak) with your work e-mail address. PLAN never sees your password.
3. After sign-in your session stays active in a secure browser cookie. Choose Sign out in the user menu to end it; this also ends your identity provider session, so the next sign-in asks for your password again.

If sign-in fails, you are returned to the sign-in page with a short explanation; start again from step 1. Sessions expire after a period of inactivity set by your administrator.

## Choosing and switching organization
One person can belong to several organizations (for example a client and an employer). They are separate: what you see and what you may do in one organization says nothing about another.

- After sign-in with one organization, you go straight to the dashboard. With several, you choose one on the select-organization screen.
- The organization switcher in the top bar shows the current organization and lets you switch at any time. Your role label changes with it, because your role is per organization.
- If your membership in an organization is suspended or removed, that organization is greyed out with the reason, and access stops on your next click. Nothing else is affected.

## Accepting an invitation
1. Open the link in your invitation e-mail. The page shows the organization, who invited you, the role you will get, and when the link expires.
2. Sign in with the same e-mail address the invitation was sent to. A different address cannot accept it, and the address must be verified at the identity provider.
3. Choose Accept. You are taken to the organization's dashboard with the invited role.

Each link works once and expires (7 days by default). If it says the link expired, was used, or was withdrawn, ask the person who invited you for a new one. You can accept invitations from several organizations with the same sign-in.

## Members and roles (if your role allows it)
- Members (`/organization/members`): the people in your organization with their roles, department and status. Department managers see their own department.
- Roles (`/organization/roles`): the roles and the permissions each one carries. System roles cannot be edited; custom roles can.
- Granting a role gives someone a role at a scope: the whole organization, a workspace, a department, or one project. Only organization owners can grant and revoke roles; ask an owner when somebody needs one.
- Changes take effect on the person's next request, and every grant, revocation and role change is recorded in the audit log.

## Navigation
Top navigation with a contextual sidebar. You only see areas your role allows. Switch language (English/Arabic, with full right-to-left layout) and theme (light/dark) from the user menu.

## Roles
Your role determines what you can see and do; see `rbac-matrix.md`. If a page shows "no access", ask an organization owner for the needed role.

## My work
`/me/tasks` lists tasks assigned to you across projects. Open a task to read the description, checklist, comments and files, change its status, log time and answer review requests.

## Projects and tasks
- Projects (`/projects`) have phases, milestones, deliverables, members, risks, change requests and a budget tab (shown only if your role allows it). Choose a built-in or organization template when creating one.
- The Overview tab sums up every other tab. "Analyse the project" gives the status, the top risks, the reasons for delay and the next steps; "Full report" downloads everything about the project (Excel or PDF).
- The Work tab shows the delivery stages at the side and their tasks as a board, list, backlog or calendar. The Timeline tab is a Gantt chart. Save a view with your filters to reuse it.
- Files added while creating a project are in its Files tab.
- Tasks have checklists, assignees, subtasks and custom fields. A task can depend on another (finish to start); a loop of dependencies is refused.
- "Edit task" on the task page changes every detail in one form, and "Delete task" removes the task with its subtasks. Both are for the project's owner and managers and for organization owners.
- If two people edit the same task, the second save is refused with a "changed by someone else" message. Reload and apply your change again.
- Archived projects are read-only.
- You see only the projects you are in; organization owners see all of them. The project's owner and managers, and organization owners, edit its details and delete it.

## Delivery procedure and project profile
- When creating a project, turn on "Use delivery procedure": write the brief and click "Suggest templates" for the three best fits, pick one with a reason, confirm the role holders and optional merges.
- The suggested plan adds tasks for every stage plus risks, sprints and milestones; edit any of them.
- The project's "Work" tab shows phases, stages and gates. Pick a stage and press "Requirements" to tick its exit criteria and link its outputs; "Mark done" appears once nothing is missing. When a phase is finished, the project's owner and managers press its gate (G1-G3) in the list to approve it or send it back with a reason.
- "Suggest extra stages" proposes stages from the project's details, with their requirements and tasks. Nothing is added until you confirm. Gates go to Approvals automatically. "Request tailoring" sends a merge for approval as a change request.
- Progress is calculated and the status line ("... is 42% complete. Current stage: ...") can be copied.
- The "Profile" tab lists environments and test accounts (test accounts only, never production admin credentials). Members allowed to reveal secrets click "Reveal" (hidden again after 30 seconds); every reveal is audited.

## Comments, files and notifications
- Comments support mentions; a mentioned person is notified. Rich text is cleaned on the server.
- The project's owner and managers, and organization owners, can delete a project's files. A file shared with the client, handed in with a task or linked to a stage is kept, and Plane says why.
- Files upload directly to private storage and are scanned for viruses first. An infected file is quarantined and cannot be opened.
- Notifications (`/notifications`) arrive in the app in real time and by e-mail. Choose what you receive in your preferences. Each notification e-mail has a link that stops e-mails of its kind without signing in; security alerts and escalations always arrive. A failed delivery is shown so you can tell.

## Approvals
- Submit a task or content for approval; the approvers see it in `/approvals/inbox`. Paths can be sequential, parallel or conditional, and approvers can delegate.
- Rejecting or requesting changes needs a reason. The submission is frozen on a version, so approvers decide on exactly what was submitted; a material edit after approval reopens the review.
- You cannot approve your own submission when the policy separates duties.

## Time and timesheets
Log time on tasks and review the week in `/me/timesheets`. Submit the timesheet for approval when your organization requires it.

## Capacity and workload
`/workload` shows free hours, planned work and overdue work per person, week by week. Open a person to see their tasks and change the estimate, dates or assignee. Leave and work schedules are taken into account.

## Studio
Studio (`/studio`) keeps the images, designs and files of each project in one place for its marketing. Pick a project, then upload, filter or download.

## Goals and knowledge
Goals and key results are tracked in `/goals`. Link a goal to projects and its progress follows them; a goal that falls behind its dates is marked late. The knowledge base (`/knowledge`) holds reviewed articles and search that only returns what you may read, whichever search engine your organization uses; results are always checked against your permissions.

## Reports and dashboards
Reports (`/reports`) cover progress, overdue tasks, team performance, risks, time and more, with charts. They can be exported and scheduled by e-mail, and each project has a full report. The executive dashboard (`/executive`) summarizes portfolio health for roles that may see it. Exports follow your permissions.

## Client portal
Clients see only what has been shared with them explicitly, and approve work from there.

## Automation
If your organization turned it on and your role allows it, `/automation` shows rules and their runs. Press "New workflow" and describe what should happen: AI builds the rule, you read its steps and turn it on. A notification can go to named people, the people assigned to the task, or the project owner. Open a rule to edit it: pick a trigger (an event, a schedule, a date or an inbound webhook), add conditions and actions, then publish. Each run is listed under the rule with its steps; a failed run can be replayed.

## AI assistant
## AI assistant
If your organization turned AI on, `/ai` can plan a project, break a task into subtasks, list risks, summarize notes, draft content, suggest workload changes, answer report questions and search your knowledge. Anything it would create is shown as a proposal first: you apply or reject it. Your organization's AI policy decides which providers are used, the monthly budget and how long prompts are kept.

## Roles
Your role determines what you can see and do; see `rbac-matrix.md`. If a page shows "no access", ask an organization owner for the needed role. A feature that your organization turned off is hidden from the menu.
