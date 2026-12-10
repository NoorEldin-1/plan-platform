# User Guide

Status: Phase 1 draft. Expanded each phase; EN and AR versions are completed in task 4.12.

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
- Granting a role gives someone a role at a scope: the whole organization, a workspace, or a department. You can only grant a role, at a scope, that you yourself hold. If a grant is refused as "outside your grantable scope", ask an owner.
- Changes take effect on the person's next request, and every grant, revocation and role change is recorded in the audit log.

## Navigation
Top navigation with a contextual sidebar. You only see areas your role allows. Switch language (English/Arabic, with full right-to-left layout) and theme (light/dark) from the user menu.

## Roles
Your role determines what you can see and do; see `rbac-matrix.md`. If a page shows "no access", ask an organization owner for the needed role.

## Coming in later phases
Projects and tasks, approvals, time tracking, Studio (social), reports, goals, knowledge, AI assistant.
