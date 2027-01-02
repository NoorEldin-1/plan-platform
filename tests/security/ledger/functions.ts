/**
 * SECURITY DEFINER functions (they run as the table owner, i.e. past RLS) that the runtime roles may EXECUTE. The
 * suite reads the real catalog: a definer function executable by plan_app / plan_worker that is not listed here, or
 * listed with different roles, fails. Tenant-scoped ones are called from Org B's context with Org A's ids and must
 * refuse (42501); discovery and lookup ones are cross-tenant by design and say why.
 */
export type Role = 'plan_app' | 'plan_worker';

export interface ProbeIds {
  A: string;
  id(table: string): string;
}

export type DefinerFunction =
  | {
      kind: 'tenant';
      roles: readonly Role[];
      /** SQL + params called as `roles[0]` inside Org B's context, aiming at Org A. */
      probe(ids: ProbeIds): [sql: string, params: unknown[]];
      note?: string;
    }
  | { kind: 'discovery'; roles: readonly Role[]; note: string }
  | { kind: 'lookup'; roles: readonly Role[]; note: string };

export const DEFINER_FUNCTIONS: Readonly<Record<string, DefinerFunction>> = {
  plan_ai_enqueue_sources: {
    kind: 'tenant',
    roles: ['plan_worker'],
    probe: (i) => ['SELECT plan_ai_enqueue_sources($1::uuid)', [i.A]],
    note: 'queues every source of ONE organization (AI backfill); the tenant context must match',
  },
  plan_generate_recurring_task: {
    kind: 'tenant',
    roles: ['plan_worker'],
    probe: (i) => [
      `SELECT plan_generate_recurring_task($1::uuid, $2::uuid, now(), '2026-06-02', now() + interval '1 day', false)`,
      [i.A, i.id('task_templates')],
    ],
    note: 'materialises one occurrence of one template; the tenant context must match',
  },
  plan_ai_index_due: {
    kind: 'discovery',
    roles: ['plan_app'],
    note: 'lists organizations with queued AI sources (ids only); the API indexes each inside its own tenant',
  },
  plan_mcp_member_access: {
    kind: 'lookup',
    roles: ['plan_app'],
    note: 'AI access of ONE member, read only inside the acting organization (policy mcp_admin_read); never the hash or the session id; the API checks member.suspend',
  },
  plan_mcp_revoke_member_access: {
    kind: 'lookup',
    roles: ['plan_app'],
    note: 'cuts the AI access of ONE member only inside the acting organization (policy mcp_admin_revoke); the API checks member.suspend',
  },
  plan_one_os_due: {
    kind: 'discovery',
    roles: ['plan_app'],
    note: 'organizations whose One OS changes are due (ids only); the API reads each inside its own tenant',
  },
  plan_chat_retention_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'organizations with chat messages past their own limit (ids only)',
  },
  plan_chat_retention_purge: {
    kind: 'tenant',
    roles: ['plan_worker'],
    probe: (i) => ['SELECT * FROM plan_chat_retention_purge($1::uuid, now(), 10)', [i.A]],
    note: 'deletes old chat messages of ONE organization; returns counts and file ids, never content',
  },
  plan_file_retention_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'organizations with deleted files, abandoned uploads or expired exports to purge (ids only)',
  },
  plan_file_retention_mark: {
    kind: 'tenant',
    roles: ['plan_worker'],
    probe: (i) => ['SELECT * FROM plan_file_retention_mark($1::uuid, now(), 30, 10)', [i.A]],
    note: 'marks purged files and exports of ONE organization; returns kinds and ids only',
  },
  plan_competitors_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'lists due competitor profiles (org + id only); each check runs inside its own tenant',
  },
  plan_daily_summary_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'lists organizations at their summary hour (ids only); summaries are built inside each tenant',
  },
  plan_inbox_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'lists connected accounts due for an inbox pull (org + id only); each pull runs inside its tenant',
  },
  plan_support_access_expire: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'closes support grants past their expiry across tenants (status and end time only, audited per tenant)',
  },
  plan_task_recurrence_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'lists due recurring templates (org + id only); generation runs inside each tenant',
  },
  plan_approval_timer_emit: {
    kind: 'tenant',
    roles: ['plan_worker'],
    probe: (i) => [
      `SELECT plan_approval_timer_emit($1::uuid, $2::uuid, 1, '[{"eventType":"approval.escalated","payload":{}}]'::jsonb, 'sec')`,
      [i.A, i.id('approval_requests')],
    ],
  },
  plan_content_system_transition: {
    kind: 'tenant',
    roles: ['plan_worker'],
    probe: (i) => [
      `SELECT plan_content_system_transition($1::uuid, $2::uuid, 'cancelled', NULL, 'sec')`,
      [i.A, i.id('content_posts')],
    ],
  },
  plan_ensure_content_approval_templates: {
    kind: 'tenant',
    roles: ['plan_app'],
    probe: (i) => [`SELECT plan_ensure_content_approval_templates($1::uuid)`, [i.A]],
  },
  plan_ensure_leave_template: {
    kind: 'tenant',
    roles: ['plan_app'],
    probe: (i) => [`SELECT plan_ensure_leave_template($1::uuid)`, [i.A]],
  },
  plan_publishing_alert: {
    kind: 'tenant',
    roles: ['plan_worker'],
    probe: (i) => [
      `SELECT plan_publishing_alert($1::uuid, $2::uuid, '{}'::jsonb)`,
      [i.A, i.id('publishing_jobs')],
    ],
  },
  plan_publishing_lock_post: {
    kind: 'tenant',
    roles: ['plan_worker'],
    probe: (i) => [
      `SELECT * FROM plan_publishing_lock_post($1::uuid, $2::uuid)`,
      [i.A, i.id('content_posts')],
    ],
  },
  plan_publishing_member_grants: {
    kind: 'tenant',
    roles: ['plan_worker'],
    probe: (i) => [
      `SELECT * FROM plan_publishing_member_grants($1::uuid, $2::uuid)`,
      [i.A, i.id('memberships')],
    ],
  },
  plan_publishing_settle_post: {
    kind: 'tenant',
    roles: ['plan_app', 'plan_worker'],
    probe: (i) => [
      `SELECT plan_publishing_settle_post($1::uuid, $2::uuid, 'sec')`,
      [i.A, i.id('content_posts')],
    ],
  },
  plan_social_account_mark_reauth: {
    kind: 'tenant',
    roles: ['plan_app', 'plan_worker'],
    probe: (i) => [
      `SELECT plan_social_account_mark_reauth($1::uuid, $2::uuid, 'sec', 'sec')`,
      [i.A, i.id('social_accounts')],
    ],
  },
  plan_outbox_claim: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'claims due events across tenants; returns event rows to the worker role only',
  },
  plan_approval_timers_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'due approval timers (ids)',
  },
  plan_ai_conversation_owners_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'users of one organization with idle assistant conversations (ids only)',
  },
  plan_ai_retention_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'organizations with expired AI content',
  },
  plan_automation_runs_due: {
    kind: 'discovery',
    roles: ['plan_app'],
    note: 'due workflow runs (organization_id, run_id)',
  },
  plan_automation_timers_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'due automation schedules (ids)',
  },
  plan_metrics_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'accounts due for a metrics pull (ids)',
  },
  plan_publishing_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'due publishing jobs (ids)',
  },
  plan_publishing_stalled_count: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'a count (metrics gauge)',
  },
  plan_report_runs_stale: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'stale report runs (ids)',
  },
  plan_report_schedules_due: {
    kind: 'discovery',
    roles: ['plan_worker'],
    note: 'due report schedules (ids)',
  },
  plan_webhook_hook_org: {
    kind: 'lookup',
    roles: ['plan_app'],
    note: 'organization of one incoming webhook hook id (the HMAC is verified inside that tenant)',
  },
};
