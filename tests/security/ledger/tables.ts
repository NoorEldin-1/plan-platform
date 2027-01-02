/**
 * Every table of the Prisma schema, classified. Tenant tables (an `organization_id` column) get the full direct-role
 * probe set in rls.security.test.ts; the others say why they are not tenant data. The inventory test fails for a
 * table missing here (a new table must be classified) and for a stale entry.
 */
export type TableClass =
  | { kind: 'tenant'; note?: string }
  | { kind: 'organization'; note: string }
  | { kind: 'global'; note: string };

const tenant = (note?: string): TableClass => ({ kind: 'tenant', ...(note ? { note } : {}) });

export const TABLE_LEDGER: Readonly<Record<string, TableClass>> = {
  users: {
    kind: 'global',
    note: 'identities; members see each other only through memberships of their org',
  },
  permissions: { kind: 'global', note: 'the permission catalog (no tenant data)' },
  organizations: {
    kind: 'organization',
    note: 'the tenant itself: policy on id, plus member_can_read',
  },
  ai_conversation_messages: tenant(
    'owner_only: organization AND user (+ tenant_isolation TO plan_worker)',
  ),
  ai_conversations: tenant('owner_only: organization AND user'),
  ai_index_queue: tenant(),
  ai_pending_actions: tenant(
    'owner_only: organization AND user (+ tenant_isolation TO plan_worker)',
  ),
  ai_proposals: tenant(),
  chat_channel_members: tenant(
    'no content; readable inside the organization for the channel policy',
  ),
  chat_channels: tenant('members_only: organization AND (open channel OR a member)'),
  chat_mentions: tenant('channel_readers: only through a visible channel'),
  chat_reactions: tenant('channel_readers: only through a visible channel'),
  chat_task_links: tenant('channel_readers: only through a visible channel'),
  chat_attachments: tenant('channel_readers: only through a visible channel'),
  chat_message_revisions: tenant('channel_readers: only through a visible message'),
  chat_messages: tenant('channel_readers: only through a visible channel'),
  competitor_profiles: tenant(),
  competitor_snapshots: tenant(),
  daily_reports: tenant(),
  daily_summary_runs: tenant(),
  embeddings: tenant(),
  legal_holds: tenant(),
  procedure_templates: tenant(),
  procedure_template_versions: tenant('immutable once published (trigger)'),
  org_role_defaults: tenant(),
  project_roles: tenant(),
  project_stages: tenant(),
  stage_criteria: tenant(),
  stage_outputs: tenant(),
  tailoring_logs: tenant('append-only evidence: SELECT and INSERT only'),
  mcp_tokens: tenant(
    'own tokens only (organization AND user), plus token_lookup by the presented hash',
  ),
  mcp_action_approvals: tenant('own requests only (organization AND user)'),
  mcp_connections: tenant('own connected apps only (organization AND user)'),
  template_recommendations: tenant(),
  project_environments: tenant(),
  project_profile_items: tenant(),
  content_plan_imports: tenant(),
  content_plan_posts: tenant(),
  content_plan_channels: tenant(),
  content_plan_ideas: tenant(),
  content_plan_import_rows: tenant(),
  one_os_connections: tenant('sealed key only (CHECK on the blob prefix)'),
  environment_credentials: tenant('sealed secrets only (CHECK on the blob prefix)'),
  social_inbox_items: tenant(),
  social_inbox_pulls: tenant(),
  support_access_grants: tenant(),
  task_template_occurrences: tenant(),
  task_templates: tenant(),
  ai_policies: tenant(),
  ai_usage: tenant(),
  allocations: tenant(),
  approval_decisions: tenant(),
  approval_delegations: tenant(),
  approval_request_steps: tenant(),
  approval_requests: tenant(),
  approval_step_approvers: tenant(),
  approval_template_versions: tenant(),
  approval_templates: tenant(),
  audit_logs: tenant('append-only: SELECT and INSERT policies only'),
  automation_destinations: tenant(),
  brand_members: tenant(),
  brands: tenant(),
  budget_expenses: tenant(),
  budget_lines: tenant(),
  campaigns: tenant(),
  change_requests: tenant(),
  client_access_grants: tenant(),
  client_share_recipients: tenant(),
  client_shares: tenant(),
  comment_mentions: tenant(),
  comment_revisions: tenant(),
  comments: tenant(),
  content_approval_files: tenant(),
  content_approval_settings: tenant(),
  content_ideas: tenant(),
  content_media_refs: tenant(),
  content_posts: tenant(),
  content_variants: tenant(),
  content_versions: tenant(),
  custom_field_definitions: tenant(),
  deliverable_versions: tenant(),
  deliverables: tenant(),
  departments: tenant(),
  export_jobs: tenant(),
  files: tenant(),
  holidays: tenant(),
  idempotency_keys: tenant(),
  invitations: tenant('plus token_lookup: exactly the invitation whose hash is presented'),
  key_result_check_ins: tenant(),
  key_results: tenant(),
  knowledge_documents: tenant(),
  knowledge_folders: tenant(),
  leave_entries: tenant(),
  media_asset_versions: tenant(),
  media_assets: tenant(),
  membership_role_grants: tenant(),
  memberships: tenant('plus own_memberships_read: a user lists its own memberships (org switcher)'),
  milestones: tenant(),
  notification_deliveries: tenant(),
  notification_preferences: tenant('owner_only: organization AND user'),
  notifications: tenant('recipient_only: organization AND recipient user'),
  objective_projects: tenant(),
  objectives: tenant(),
  outbox_events: tenant(),
  project_budget_settings: tenant(),
  push_subscriptions: tenant(
    'readable in the organization to know whom to tell; the API returns only a count',
  ),
  project_members: tenant(),
  project_phases: tenant(),
  project_task_counters: tenant(),
  project_templates: tenant(),
  projects: tenant(),
  publishing_job_events: tenant(),
  publishing_jobs: tenant(),
  publishing_schedules: tenant(),
  report_schedule_recipients: tenant(),
  report_schedule_runs: tenant(),
  report_schedules: tenant(),
  risks: tenant(),
  role_permissions: tenant(),
  roles: tenant(),
  saved_views: tenant(),
  schedule_assignments: tenant(),
  social_account_locks: tenant(),
  social_accounts: tenant(),
  social_metric_pulls: tenant('no grant to plan_app / plan_worker at all'),
  social_metrics: tenant(),
  social_oauth_transactions: tenant(),
  social_publish_attempts: tenant(),
  sprint_task_events: tenant(),
  sprints: tenant(),
  task_assignees: tenant(),
  task_checklist_items: tenant(),
  task_dependencies: tenant(),
  task_status_history: tenant(),
  task_submission_items: tenant(),
  task_submissions: tenant(),
  tasks: tenant(),
  teams: tenant(),
  tenant_feature_flags: tenant(),
  tenant_settings: tenant(),
  time_entries: tenant(),
  time_entry_revisions: tenant(),
  timesheet_events: tenant(),
  timesheet_settings: tenant(),
  timesheets: tenant(),
  webhook_hooks: tenant(),
  webhook_receipts: tenant(),
  work_schedules: tenant(),
  workflow_actions: tenant(),
  workflow_runs: tenant(),
  workflow_versions: tenant(),
  workflows: tenant(),
  workspaces: tenant(),
};

/**
 * Tenant tables that may legitimately hold no Org A row after seeding (their probes then run on structure only).
 * Each needs a reason; an entry whose table DOES have rows is reported as stale.
 */
export const EMPTY_AFTER_SEED: Readonly<Record<string, string>> = {
  ai_usage:
    'written by AI calls only; no AI producer reachable on main without a provider (4.4 pending)',
  content_approval_files: 'written only when a client approval carries files (portal flow)',
  content_media_refs:
    'written only when a post references media versions; seeding posts carry no media',
  idempotency_keys: 'written by worker side effects (automation actions / publishing) only',
  notification_deliveries: 'written by the worker delivery fan-out only',
  report_schedule_runs: 'written by the report-schedule worker tick only',
  social_account_locks: 'held transiently by the publishing worker only',
  social_metric_pulls: 'written by the metrics worker job only',
  social_metrics: 'written by the metrics worker job only',
  social_publish_attempts: 'written by the publishing worker job only',
  webhook_receipts: 'written by provider webhook intake only',
  workflow_actions: 'written by the automation executor only',
};

/**
 * RLS policies other than the org-anchored ones. A policy qualifies as org-anchored when its USING (and WITH CHECK)
 * reference `app.org_id`. Anything else must be listed: who it applies to and why it cannot cross tenants.
 * `TO plan_migrator` scan policies are opened only by a SECURITY DEFINER function's transaction-local flag; the
 * probes prove plan_app and plan_worker setting the same flag see nothing.
 */
export const EXTRA_POLICIES: Readonly<Record<string, string>> = {
  'tenant_settings.chat_retention_scan':
    'TO plan_migrator, opened by plan_chat_retention_due() and _purge()',
  'legal_holds.chat_retention_scan':
    'TO plan_migrator, opened by plan_chat_retention_due() and _purge()',
  'chat_channels.chat_retention_scan':
    'TO plan_migrator, opened by plan_chat_retention_due() and _purge()',
  'chat_messages.chat_retention':
    'TO plan_migrator, opened by plan_chat_retention_purge() for one organization',
  'chat_message_revisions.chat_retention':
    'TO plan_migrator, opened by plan_chat_retention_purge() for one organization',
  'chat_mentions.chat_retention':
    'TO plan_migrator, opened by plan_chat_retention_purge() for one organization',
  'chat_reactions.chat_retention':
    'TO plan_migrator, opened by plan_chat_retention_purge() for one organization',
  'chat_task_links.chat_retention':
    'TO plan_migrator, opened by plan_chat_retention_purge() for one organization',
  'chat_attachments.chat_retention':
    'TO plan_migrator, opened by plan_chat_retention_purge() for one organization',
  'files.chat_retention':
    'TO plan_migrator, opened by plan_chat_retention_purge() for one organization',
  'files.file_retention_scan': 'TO plan_migrator, opened by plan_file_retention_due()',
  'export_jobs.file_retention_scan': 'TO plan_migrator, opened by plan_file_retention_due()',
  'notifications.chat_retention':
    'TO plan_migrator, opened by plan_chat_retention_purge() for one organization',
  'outbox_events.chat_retention':
    'TO plan_migrator, opened by plan_chat_retention_purge() for one organization',
  'social_accounts.inbox_scan': 'TO plan_migrator, opened by plan_inbox_due()',
  'social_inbox_pulls.inbox_scan': 'TO plan_migrator, opened by plan_inbox_due()',
  'organizations.daily_summary_scan': 'TO plan_migrator, opened by plan_daily_summary_due()',
  'tenant_settings.daily_summary_scan': 'TO plan_migrator, opened by plan_daily_summary_due()',
  'daily_summary_runs.daily_summary_scan': 'TO plan_migrator, opened by plan_daily_summary_due()',
  'ai_index_queue.ai_index_queue_scan': 'TO plan_migrator, opened by plan_ai_index_due()',
  'one_os_connections.one_os_scan': 'TO plan_migrator, opened by plan_one_os_due()',
  'ai_conversations.ai_retention_scan':
    'TO plan_migrator, opened by the AI retention discovery function',
  'ai_proposals.ai_retention_scan':
    'TO plan_migrator, opened by the AI retention discovery function',
  'support_access_grants.support_access_expiry_scan':
    'TO plan_migrator, opened by plan_support_access_expire()',
  'task_templates.task_recurrence_scan': 'TO plan_migrator, opened by plan_task_recurrence_due()',
  'projects.task_recurrence_scan_projects':
    'TO plan_migrator, opened by plan_task_recurrence_due()',
  'competitor_profiles.competitors_scan': 'TO plan_migrator, opened by plan_competitors_due()',
  'organizations.member_can_read':
    'a user reads the organizations it is a member of (user context)',
  'memberships.own_memberships_read': 'a user reads its own memberships (user context)',
  'invitations.token_lookup': 'the invitation whose token hash is presented, read-only',
  'mcp_tokens.own_tokens': 'a user reads and revokes its own tokens in the acting organization',
  'mcp_action_approvals.own_approvals':
    'a user reads and decides only the requests made in its own name, in the acting organization',
  'mcp_connections.own_connections':
    'a user reads and cuts its own connected apps in the acting organization',
  'mcp_connections.mcp_admin_read': 'TO plan_migrator, opened by plan_mcp_member_access()',
  'mcp_connections.mcp_admin_revoke': 'TO plan_migrator, opened by plan_mcp_revoke_member_access()',
  'mcp_tokens.mcp_admin_read': 'TO plan_migrator, opened by plan_mcp_member_access()',
  'mcp_tokens.mcp_admin_revoke': 'TO plan_migrator, opened by plan_mcp_revoke_member_access()',
  'mcp_tokens.token_lookup':
    'the token whose hash is presented, inside the organization of the MCP URL, read-only',
  'approval_requests.approval_timers_scan':
    'TO plan_migrator, opened by plan_approval_timers_due()',
  'approval_request_steps.approval_timers_scan':
    'TO plan_migrator, opened by plan_approval_timers_due()',
  'ai_usage.ai_retention_scan': 'TO plan_migrator, opened by the AI retention discovery function',
  'ai_policies.ai_retention_scan':
    'TO plan_migrator, opened by the AI retention discovery function',
  'outbox_events.outbox_dispatcher': 'TO plan_migrator, opened by plan_outbox_claim()',
  'publishing_jobs.publishing_scan':
    'TO plan_migrator, opened by the publishing discovery function',
  'social_metric_pulls.metrics_scan': 'TO plan_migrator, opened by the metrics discovery function',
  'report_schedules.report_schedules_scan':
    'TO plan_migrator, opened by the report schedule discovery function',
  'report_schedule_runs.report_schedule_runs_scan':
    'TO plan_migrator, opened by the report run discovery function',
  'workflows.automation_intake':
    'TO plan_migrator, scoped to ONE organization id by the intake function',
  'workflow_runs.automation_intake':
    'TO plan_migrator, scoped to ONE organization id by the intake function',
  'workflow_runs.automation_runs_scan': 'TO plan_migrator, opened by plan_automation_runs_due()',
  'workflows.automation_timers_scan':
    'TO plan_migrator, opened by the automation timers discovery function',
  'webhook_hooks.webhook_hooks_lookup': 'TO plan_migrator, opened by plan_webhook_hook_org()',
};
