import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Static guard rails: schema.prisma and the raw SQL migrations must agree on
// the tenant-isolation rules, so a new table cannot silently ship without RLS.

const root = join(import.meta.dirname, '..');
const schema = readFileSync(join(root, 'prisma/schema.prisma'), 'utf8');
const migrationsDir = join(root, 'prisma/migrations');
const migrationSql = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((d) => readFileSync(join(migrationsDir, d.name, 'migration.sql'), 'utf8'))
  .join('\n');

interface Model {
  name: string;
  table: string;
  body: string;
}

const models: Model[] = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map((m) => {
  const body = m[2] ?? '';
  return { name: m[1] ?? '', body, table: /@@map\("(\w+)"\)/.exec(body)?.[1] ?? '' };
});

const tenantModels = models.filter((m) => /organizationId\s+String/.test(m.body));
const globalModels = models.filter((m) => !tenantModels.includes(m) && m.name !== 'Organization');

describe('schema/migration consistency', () => {
  it('finds the expected tables', () => {
    expect(models.map((m) => m.table).sort()).toEqual(
      [
        'automation_destinations',
        'support_access_grants',
        'daily_reports',
        'daily_summary_runs',
        'webhook_hooks',
        'webhook_receipts',
        'workflow_actions',
        'workflow_runs',
        'workflow_versions',
        'workflows',
        'approval_decisions',
        'approval_delegations',
        'approval_request_steps',
        'approval_requests',
        'approval_step_approvers',
        'approval_template_versions',
        'approval_templates',
        'audit_logs',
        'custom_field_definitions',
        'deliverable_versions',
        'deliverables',
        'departments',
        'files',
        'idempotency_keys',
        'invitations',
        'membership_role_grants',
        'memberships',
        'notification_deliveries',
        'comments',
        'comment_revisions',
        'comment_mentions',
        'notification_preferences',
        'notifications',
        'milestones',
        'organizations',
        'outbox_events',
        'permissions',
        'project_members',
        'project_phases',
        'project_templates',
        'projects',
        'role_permissions',
        'roles',
        'teams',
        'tasks',
        'task_checklist_items',
        'task_assignees',
        'project_task_counters',
        'task_dependencies',
        'task_status_history',
        'task_submissions',
        'task_submission_items',
        'sprints',
        'sprint_task_events',
        'risks',
        'change_requests',
        'project_budget_settings',
        'budget_lines',
        'budget_expenses',
        'saved_views',
        'task_templates',
        'task_template_occurrences',
        'social_accounts',
        'social_oauth_transactions',
        'social_publish_attempts',
        'social_account_locks',
        'social_metrics',
        'social_metric_pulls',
        'social_inbox_items',
        'social_inbox_pulls',
        'competitor_profiles',
        'legal_holds',
        'competitor_snapshots',
        'objectives',
        'objective_projects',
        'key_results',
        'key_result_check_ins',
        'knowledge_folders',
        'knowledge_documents',
        'time_entries',
        'time_entry_revisions',
        'timesheets',
        'timesheet_events',
        'timesheet_settings',
        'brands',
        'brand_members',
        'campaigns',
        'media_assets',
        'media_asset_versions',
        'content_ideas',
        'content_posts',
        'content_variants',
        'content_media_refs',
        'content_versions',
        'client_access_grants',
        'client_shares',
        'client_share_recipients',
        'export_jobs',
        'report_schedules',
        'report_schedule_recipients',
        'report_schedule_runs',
        'tenant_settings',
        'tenant_feature_flags',
        'work_schedules',
        'schedule_assignments',
        'holidays',
        'leave_entries',
        'allocations',
        'content_approval_settings',
        'content_approval_files',
        'publishing_schedules',
        'publishing_jobs',
        'publishing_job_events',
        'ai_policies',
        'ai_usage',
        'ai_proposals',
        'chat_channels',
        'chat_channel_members',
        'chat_messages',
        'chat_message_revisions',
        'chat_mentions',
        'chat_reactions',
        'chat_attachments',
        'chat_task_links',
        'push_subscriptions',
        'ai_conversations',
        'ai_conversation_messages',
        'ai_pending_actions',
        'embeddings',
        'ai_index_queue',
        'procedure_templates',
        'procedure_template_versions',
        'org_role_defaults',
        'project_roles',
        'project_stages',
        'stage_criteria',
        'stage_outputs',
        'tailoring_logs',
        'template_recommendations',
        'mcp_tokens',
        'mcp_action_approvals',
        'mcp_connections',
        'project_environments',
        'project_profile_items',
        'content_plan_imports',
        'content_plan_posts',
        'content_plan_channels',
        'content_plan_ideas',
        'content_plan_import_rows',
        'one_os_connections',
        'environment_credentials',
        'users',
        'workspaces',
      ].sort(),
    );
    expect(globalModels.map((m) => m.table).sort()).toEqual(['permissions', 'users']);
  });

  it.each(tenantModels.map((m) => [m.table, m] as const))(
    '%s has ENABLE + FORCE ROW LEVEL SECURITY and a policy',
    (table) => {
      expect(migrationSql).toMatch(new RegExp(`'${table}'|"${table}"`));
      const forced =
        new RegExp(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`).test(migrationSql) ||
        // tables handled by the uniform DO-loop
        new RegExp(`FOREACH t IN ARRAY ARRAY\\[[^\\]]*'${table}'`).test(migrationSql);
      expect(forced).toBe(true);
    },
  );

  it('organizations is also forced', () => {
    expect(migrationSql).toContain('ALTER TABLE "organizations" FORCE ROW LEVEL SECURITY');
  });

  it('the uniform loop enables AND forces RLS', () => {
    expect(migrationSql).toContain('ALTER TABLE %I ENABLE ROW LEVEL SECURITY');
    expect(migrationSql).toContain('ALTER TABLE %I FORCE ROW LEVEL SECURITY');
  });

  it.each(tenantModels.filter((m) => !/@@id/.test(m.body)).map((m) => [m.name, m] as const))(
    '%s exposes @@unique([organizationId, id]) for org-aware FKs',
    (_n, m) => {
      expect(m.body).toMatch(/@@unique\(\[organizationId, id\]\)/);
    },
  );

  it('every relation between tenant models is org-aware (composite, includes organizationId)', () => {
    const tenantNames = new Set(tenantModels.map((m) => m.name));
    const offenders: string[] = [];
    for (const m of tenantModels) {
      for (const rel of m.body.matchAll(/^\s+(\w+)\s+(\w+)\??\s+(?:@relation\([^)]*\))/gm)) {
        const [line, field, target] = rel;
        if (!tenantNames.has(target ?? '')) continue;
        if (!/fields:\s*\[organizationId,/.test(line)) offenders.push(`${m.name}.${field}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('no tenant FK ever cascades deletes across tenant rows except role_permissions->roles', () => {
    const cascades = [
      ...migrationSql.matchAll(
        /ALTER TABLE "(\w+)" ADD CONSTRAINT "(\w+)" FOREIGN KEY[^;]*ON DELETE CASCADE/g,
      ),
    ].map((m) => m[2]);
    expect(cascades).toEqual(['role_permissions_organization_id_role_id_fkey']);
  });

  it('policies read the context with missing_ok and NULLIF', () => {
    const uses = [...migrationSql.matchAll(/current_setting\('app\.\w+', true\)/g)];
    expect(uses.length).toBeGreaterThan(5);
    expect(migrationSql).not.toMatch(/current_setting\('app\.\w+'\)/);
    expect(migrationSql).not.toMatch(/(?<!NULLIF\()current_setting\('app\.org_id', true\)::uuid/);
  });

  it('never grants plan_app anything on audit_logs beyond SELECT, INSERT', () => {
    expect(migrationSql).toMatch(/GRANT SELECT, INSERT ON "audit_logs" TO plan_app/);
    expect(migrationSql).not.toMatch(/GRANT[^;]*(UPDATE|DELETE|TRUNCATE|ALL)[^;]*"audit_logs"/);
  });
});
