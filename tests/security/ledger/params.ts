/**
 * Where the value of every path parameter comes from when an operation is replayed against Org A.
 *
 * A rule matches the path template UP TO AND INCLUDING the parameter by suffix (`'/projects/{id}'` matches
 * `/projects/{id}` and `/projects/{id}/tasks`); the first matching rule wins, so specific rules come first.
 *  - `{ table }`   the id of a real Org A row of that table (seeded through the API; see support/seed.ts)
 *  - `{ value }`   a literal (dates, metric names, provider names, tokens): not a tenant resource
 *
 * The inventory test fails for a path parameter no rule covers: a new route has to say what it addresses.
 */
export type ParamSource = { table: string } | { value: string };

export const PARAM_RULES: readonly (readonly [suffix: string, source: ParamSource])[] = [
  // approvals
  ['/approvals/delegations/{id}', { table: 'approval_delegations' }],
  ['/approvals/requests/{id}', { table: 'approval_requests' }],
  ['/approvals/templates/{id}', { table: 'approval_templates' }],
  // automation
  ['/automation/destinations/{id}', { table: 'automation_destinations' }],
  ['/automation/hooks/{id}', { table: 'webhook_hooks' }],
  ['/automation/runs/{id}', { table: 'workflow_runs' }],
  ['/automation/workflows/{id}', { table: 'workflows' }],
  ['/webhooks/automation/{hookId}', { table: 'webhook_hooks' }],
  ['/webhooks/{provider}', { value: 'mock' }],
  // brands, content, social, publishing
  ['/brands/{id}/accounts/{socialAccountId}', { table: 'social_accounts' }],
  ['/brands/{id}/members/{membershipId}', { table: 'memberships' }],
  ['/brands/{id}', { table: 'brands' }],
  ['/campaigns/{id}', { table: 'campaigns' }],
  ['/content/approvals/{requestId}', { table: 'approval_requests' }],
  ['/content/brands/{brandId}', { table: 'brands' }],
  ['/content/ideas/{id}', { table: 'content_ideas' }],
  ['/content/media/{id}', { table: 'media_assets' }],
  ['/content/posts/{id}/versions/{versionId}', { table: 'content_versions' }],
  ['/content/posts/{id}', { table: 'content_posts' }],
  ['/content-plan/posts/{id}', { table: 'content_plan_posts' }],
  ['/content-plan/ideas/{id}', { table: 'content_plan_ideas' }],
  ['/content-plan/imports/{id}', { table: 'content_plan_imports' }],
  ['/content/posts/{postId}', { table: 'content_posts' }],
  ['/publishing/jobs/{id}', { table: 'publishing_jobs' }],
  ['/publishing/posts/{postId}', { table: 'content_posts' }],
  ['/publishing/schedules/{id}', { table: 'publishing_schedules' }],
  ['/social/accounts/{id}', { table: 'social_accounts' }],
  // budget, capacity
  ['/budget/lines/{id}', { table: 'budget_lines' }],
  ['/capacity/allocations/{id}', { table: 'allocations' }],
  ['/capacity/assignments/{id}', { table: 'schedule_assignments' }],
  ['/capacity/holidays/{id}', { table: 'holidays' }],
  ['/capacity/leave/{id}', { table: 'leave_entries' }],
  ['/capacity/schedules/{id}', { table: 'work_schedules' }],
  // collaboration
  ['/change-requests/{id}', { table: 'change_requests' }],
  ['/comments/{id}', { table: 'comments' }],
  ['/chat/channels/{id}/members/{userId}', { table: 'users' }],
  ['/chat/channels/{id}', { table: 'chat_channels' }],
  ['/chat/messages/{id}', { table: 'chat_messages' }],
  ['/chat/tasks/{id}', { table: 'tasks' }],
  ['/dashboards/executive/drilldown/{metric}', { value: 'overdue-tasks' }],
  ['/departments/{id}', { table: 'departments' }],
  ['/files/deliverables/{deliverableId}', { table: 'deliverables' }],
  ['/files/{id}', { table: 'files' }],
  ['/goals/key-results/{id}', { table: 'key_results' }],
  ['/goals/objectives/{id}', { table: 'objectives' }],
  ['/invites/{token}', { value: 'security-probe-unknown-token' }],
  ['/knowledge/documents/{id}', { table: 'knowledge_documents' }],
  ['/knowledge/folders/{id}', { table: 'knowledge_folders' }],
  // organization
  ['/members/{id}', { table: 'memberships' }],
  ['/memberships/{id}/grants/{grantId}', { table: 'membership_role_grants' }],
  ['/memberships/{id}', { table: 'memberships' }],
  ['/notifications/{id}', { table: 'notifications' }],
  ['/organizations/{id}', { table: 'organizations' }],
  ['/mcp/{organizationId}', { table: 'organizations' }],
  ['/mcp-approvals/{id}', { value: '00000000-0000-4000-8000-000000000000' }],
  ['/mcp-connections/{id}', { value: '00000000-0000-4000-8000-000000000000' }],
  ['/mcp-tokens/{id}', { value: '00000000-0000-4000-8000-000000000000' }],
  ['/oauth-protected-resource/{organizationId}', { table: 'organizations' }],
  ['/organizations/{orgId}/invitations/{id}', { table: 'invitations' }],
  ['/organizations/{orgId}', { table: 'organizations' }],
  ['/roles/{id}', { table: 'roles' }],
  ['/teams/{id}', { table: 'teams' }],
  // client portal
  ['/portal/approvals/{requestId}', { table: 'approval_requests' }],
  ['/portal/content-approvals/{requestId}/files/{fileId}', { table: 'files' }],
  ['/portal/content-approvals/{requestId}', { table: 'approval_requests' }],
  ['/portal/projects/{projectId}/deliverables/{deliverableId}', { table: 'deliverables' }],
  ['/portal/projects/{projectId}', { table: 'projects' }],
  // fix wave 2 and phase 4
  ['/ai/agent/actions/{id}', { table: 'ai_pending_actions' }],
  ['/ai/agent/conversations/{id}', { table: 'ai_conversations' }],
  ['/ai/proposals/{id}', { table: 'ai_proposals' }],
  ['/legal-holds/{id}', { table: 'legal_holds' }],
  ['/procedure-templates/{id}', { table: 'procedure_templates' }],
  ['/studio/competitors/{id}', { table: 'competitor_profiles' }],
  ['/studio/inbox/{id}', { table: 'social_inbox_items' }],
  ['/support-access/grants/{id}', { table: 'support_access_grants' }],
  ['/task-templates/{id}', { table: 'task_templates' }],
  // projects and work
  ['/project-templates/{id}', { table: 'project_templates' }],
  ['/projects/{id}/deliverables/{deliverableId}', { table: 'deliverables' }],
  ['/projects/{id}/members/{membershipId}', { table: 'memberships' }],
  ['/projects/{id}/milestones/{milestoneId}', { table: 'milestones' }],
  ['/projects/{id}/phases/{phaseId}', { table: 'project_phases' }],
  [
    '/projects/{id}/environments/{envId}/credentials/{credId}',
    { table: 'environment_credentials' },
  ],
  ['/projects/{id}/profile/items/{itemId}', { table: 'project_profile_items' }],
  ['/projects/{id}/environments/{envId}', { table: 'project_environments' }],
  ['/projects/{id}/procedure/stages/{code}/criteria/{key}', { value: 'scope' }],
  ['/projects/{id}/procedure/stages/{code}/outputs/{key}', { value: 'brief' }],
  ['/projects/{id}/procedure/stages/{code}', { value: 'S1' }],
  ['/projects/{id}/procedure/gates/{code}', { value: 'G1' }],
  ['/projects/{id}', { table: 'projects' }],
  ['/client-access/grants/{grantId}', { table: 'client_access_grants' }],
  ['/client-access/shares/{shareId}', { table: 'client_shares' }],
  ['/custom-fields/{fieldId}', { table: 'custom_field_definitions' }],
  ['/projects/{projectId}', { table: 'projects' }],
  ['/reports/exports/{id}', { table: 'export_jobs' }],
  ['/reports/schedules/{id}', { table: 'report_schedules' }],
  ['/risks/{id}', { table: 'risks' }],
  ['/saved-views/{id}', { table: 'saved_views' }],
  ['/sprints/{id}', { table: 'sprints' }],
  ['/tasks/{id}/checklist/{itemId}', { table: 'task_checklist_items' }],
  ['/tasks/{id}/dependencies/{dependencyId}', { table: 'task_dependencies' }],
  ['/tasks/{id}', { table: 'tasks' }],
  ['/time/entries/{id}', { table: 'time_entries' }],
  ['/timesheets/period/{date}', { value: '2026-06-02' }],
  ['/timesheets/{id}', { table: 'timesheets' }],
];

/** The rule for parameter `param` of `path`, or undefined. */
export function paramSource(path: string, param: string): ParamSource | undefined {
  const end = path.indexOf(`{${param}}`) + param.length + 2;
  const prefix = path.slice(0, end);
  return PARAM_RULES.find(([suffix]) => prefix.endsWith(suffix))?.[1];
}
