import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createOrgFixture,
  createPermission,
  inTx,
  isError,
  makePool,
  probe,
  sha256,
  type OrgFixture,
} from './testing/harness.js';
import './testing/provided.js';

const urls = inject('pgUrls');
let app: pg.Pool;
let worker: pg.Pool;
let migrator: pg.Pool;
let su: pg.Pool;
let A: OrgFixture;

const TENANT_TABLES = [
  'organizations',
  'workspaces',
  'departments',
  'teams',
  'memberships',
  'roles',
  'role_permissions',
  'membership_role_grants',
  'invitations',
  'audit_logs',
  'outbox_events',
  'idempotency_keys',
];

beforeAll(async () => {
  app = makePool(urls.app);
  worker = makePool(urls.worker);
  migrator = makePool(urls.migrator);
  su = makePool(urls.superuser);
  A = await createOrgFixture(app, 'a', await createPermission(migrator));
});

afterAll(async () => {
  await Promise.all([app.end(), worker.end(), migrator.end(), su.end()]);
});

const code = (r: unknown): string | undefined => (isError(r) ? r.error.code : undefined);

describe('pgvector', () => {
  it('the vector extension is installed (pgvector/pgvector:0.8.7-pg16 image) and usable for 768-d vectors', async () => {
    const { rows } = await su.query(`SELECT extname FROM pg_extension WHERE extname = 'vector'`);
    expect(rows).toEqual([{ extname: 'vector' }]);
    const v = await su.query(
      `SELECT vector_dims(('[' || array_to_string(array_fill(0.5::float4, ARRAY[768]), ',') || ']')::vector) AS d`,
    );
    expect(v.rows[0]).toEqual({ d: 768 });
  });
});

describe('role attributes', () => {
  it('plan_app: no superuser, no BYPASSRLS, no createdb/createrole, not replication', async () => {
    const { rows } = await su.query(
      `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolcanlogin
         FROM pg_roles WHERE rolname = 'plan_app'`,
    );
    expect(rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolreplication: false,
      rolcanlogin: true,
    });
  });

  it('plan_worker has exactly the same restricted attributes as plan_app (no BYPASSRLS, no superuser, not an owner)', async () => {
    const { rows } = await su.query(
      `SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolcanlogin
         FROM pg_roles WHERE rolname = 'plan_worker'`,
    );
    expect(rows[0]).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolreplication: false,
      rolcanlogin: true,
    });
    const members = await su.query(
      `SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = 'plan_worker'`,
    );
    expect(members.rows[0]).toEqual({ n: 0 });
    const owned = await su.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'plan_worker'`,
    );
    expect(owned.rows[0]).toEqual({ n: 0 });
  });

  it('plan_migrator is not a superuser and does not bypass RLS either', async () => {
    const { rows } = await su.query(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'plan_migrator'`,
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('plan_app is not a member of any other role (cannot SET ROLE into the owner)', async () => {
    const { rows } = await su.query(
      `SELECT count(*)::int AS n FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member WHERE r.rolname = 'plan_app'`,
    );
    expect(rows[0]).toEqual({ n: 0 });
  });

  it('plan_migrator owns every table, plan_app owns nothing', async () => {
    const { rows } = await su.query(
      `SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public'`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(14);
    for (const r of rows) expect(r.tableowner).toBe('plan_migrator');
    const owned = await su.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'plan_app'`,
    );
    expect(owned.rows[0]).toEqual({ n: 0 });
  });
});

describe('catalog: RLS is on and forced everywhere it must be', () => {
  it('every tenant table has ENABLE + FORCE row level security', async () => {
    const { rows } = await su.query(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname`,
    );
    const byName = new Map(rows.map((r) => [r.relname as string, r]));
    for (const t of TENANT_TABLES) {
      expect(byName.get(t), t).toMatchObject({ relrowsecurity: true, relforcerowsecurity: true });
    }
    for (const t of ['users', 'permissions']) {
      expect(byName.get(t), t).toMatchObject({ relrowsecurity: false });
    }
  });

  it('every tenant table has at least one policy, and policies key on the context setting', async () => {
    const { rows } = await su.query(
      `SELECT tablename, policyname, cmd, roles, qual, with_check FROM pg_policies WHERE schemaname = 'public'`,
    );
    for (const t of TENANT_TABLES) {
      const ps = rows.filter((r) => r.tablename === t);
      expect(ps.length, t).toBeGreaterThan(0);
    }
    for (const p of rows.filter(
      (r) =>
        ![
          'outbox_dispatcher',
          'approval_timers_scan',
          'report_schedules_scan',
          'report_schedule_runs_scan',
          'publishing_scan',
          'metrics_scan',
          'inbox_scan',
          'competitors_scan',
          'ai_retention_scan',
          'ai_index_queue_scan',
          'one_os_scan',
          'automation_intake',
          'automation_runs_scan',
          'automation_timers_scan',
          'webhook_hooks_lookup',
          'support_access_expiry_scan',
          'task_recurrence_scan',
          'task_recurrence_scan_projects',
          'daily_summary_scan',
          'chat_retention_scan',
          'chat_retention',
          'file_retention_scan',
          'mcp_admin_read',
          'mcp_admin_revoke',
        ].includes(r.policyname),
    )) {
      const expr = `${p.qual ?? ''} ${p.with_check ?? ''}`;
      expect(expr, `${p.tablename}.${p.policyname}`).toMatch(
        /current_setting\('app\.(org_id|user_id|invite_token_hash|mcp_token_hash)'::text, true\)/,
      );
      expect(String(p.roles)).toBe('{public}');
    }
    // The ONE role-specific policy: lets the SECURITY DEFINER claim function (owned by plan_migrator) see
    // due outbox events across tenants, only while it has raised its own transaction-local flag.
    const dispatcher = rows.filter((r) => r.policyname === 'outbox_dispatcher');
    expect(dispatcher).toHaveLength(1);
    expect(dispatcher[0]).toMatchObject({ tablename: 'outbox_events', roles: '{plan_migrator}' });
    expect(`${dispatcher[0].qual} ${dispatcher[0].with_check}`).toMatch(
      /current_setting\('app\.outbox_dispatch'::text, true\) = 'on'::text/,
    );
    // Deleting old chat messages: only the owner of its functions, only behind its own flag, and in shared tables only
    // the rows of the chat.
    const retention = rows.filter((r) => r.policyname.startsWith('chat_retention'));
    expect(retention.map((r) => `${r.tablename} ${r.cmd}`).sort()).toEqual([
      'chat_attachments ALL',
      'chat_channels SELECT',
      'chat_mentions ALL',
      'chat_message_revisions ALL',
      'chat_messages ALL',
      'chat_reactions ALL',
      'chat_task_links ALL',
      'files ALL',
      'legal_holds SELECT',
      'notifications ALL',
      'outbox_events ALL',
      'tenant_settings SELECT',
    ]);
    for (const p of retention) {
      expect(String(p.roles), p.tablename).toBe('{plan_migrator}');
      expect(p.qual, p.tablename).toContain(
        "current_setting('app.chat_retention'::text, true) = 'on'::text",
      );
      if (['files', 'notifications', 'outbox_events'].includes(p.tablename))
        expect(p.qual, p.tablename).toMatch(/ AND .*(resource_type|event_type)/);
    }
  });

  it('file_retention_scan: SELECT-only, plan_migrator-only, open only while the purge discovery runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'file_retention_scan' ORDER BY tablename`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['export_jobs', 'SELECT', '{plan_migrator}'],
      ['files', 'SELECT', '{plan_migrator}'],
    ]);
    for (const r of rows)
      expect(r.qual).toMatch(/current_setting\('app\.file_retention'::text, true\) = 'on'::text/);
  });

  it('approval_timers_scan: SELECT-only, plan_migrator-only, open only while the timer discovery function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'approval_timers_scan' ORDER BY tablename`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['approval_request_steps', 'SELECT', '{plan_migrator}'],
      ['approval_requests', 'SELECT', '{plan_migrator}'],
    ]);
    for (const r of rows) {
      expect(r.qual).toMatch(/current_setting\('app\.approval_timers'::text, true\) = 'on'::text/);
    }
  });

  it('report schedule scans: SELECT-only, plan_migrator-only, open only while their discovery function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, policyname, cmd, roles, qual FROM pg_policies WHERE policyname IN ('report_schedules_scan', 'report_schedule_runs_scan') ORDER BY tablename`,
    );
    expect(rows.map((r) => [r.tablename, r.policyname, r.cmd, r.roles])).toEqual([
      ['report_schedule_runs', 'report_schedule_runs_scan', 'SELECT', '{plan_migrator}'],
      ['report_schedules', 'report_schedules_scan', 'SELECT', '{plan_migrator}'],
    ]);
    expect(rows[0].qual).toMatch(/current_setting\('app\.report_runs'::text, true\) = 'on'::text/);
    expect(rows[1].qual).toMatch(
      /current_setting\('app\.report_schedules'::text, true\) = 'on'::text/,
    );
  });

  it('support_access_expiry_scan: SELECT-only, plan_migrator-only, open only while the expiry function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'support_access_expiry_scan'`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['support_access_grants', 'SELECT', '{plan_migrator}'],
    ]);
    expect(rows[0].qual).toMatch(
      /current_setting\('app\.support_access_expiry'::text, true\) = 'on'::text/,
    );
  });

  it('AI features (4.4): proposals only change status; the worker only marks sources for re-indexing', async () => {
    const { rows } = await su.query(
      `SELECT c.table_name AS t, c.column_name AS col,
              has_column_privilege('plan_app', format('public.%I', c.table_name), c.column_name, 'UPDATE') AS app_u,
              has_column_privilege('plan_worker', format('public.%I', c.table_name), c.column_name, 'UPDATE') AS worker_u
         FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.table_name IN ('ai_proposals', 'embeddings', 'ai_index_queue')`,
    );
    const cols = (table: string, key: 'app_u' | 'worker_u') =>
      rows
        .filter((r) => r.t === table && r[key])
        .map((r) => r.col as string)
        .sort();
    // Payload, hash and resource versions are immutable to the API: only the decision is written.
    expect(cols('ai_proposals', 'app_u')).toEqual(['decided_at', 'result', 'status']);
    // The retention job may only empty the payload (model output); it cannot read it back (no SELECT on it).
    expect(cols('ai_proposals', 'worker_u')).toEqual(['payload', 'payload_purged_at']);
    expect(cols('embeddings', 'app_u')).toEqual([]);
    expect(cols('embeddings', 'worker_u')).toEqual([]);
    expect(cols('ai_index_queue', 'app_u')).toEqual([]);
    expect(cols('ai_index_queue', 'worker_u')).toEqual(['enqueued_at']);
  });

  it('ai_retention_scan: SELECT-only, plan_migrator-only, open only while the AI retention discovery function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'ai_retention_scan' ORDER BY tablename`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['ai_conversations', 'SELECT', '{plan_migrator}'],
      ['ai_policies', 'SELECT', '{plan_migrator}'],
      ['ai_proposals', 'SELECT', '{plan_migrator}'],
      ['ai_usage', 'SELECT', '{plan_migrator}'],
    ]);
    for (const r of rows) {
      expect(r.qual).toMatch(/current_setting\('app\.ai_retention'::text, true\) = 'on'::text/);
    }
  });

  it('daily_summary_scan: SELECT-only, plan_migrator-only, open only while the daily summary discovery function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'daily_summary_scan' ORDER BY tablename`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['daily_summary_runs', 'SELECT', '{plan_migrator}'],
      ['organizations', 'SELECT', '{plan_migrator}'],
      ['tenant_settings', 'SELECT', '{plan_migrator}'],
    ]);
    for (const r of rows) {
      expect(r.qual).toMatch(/current_setting\('app\.daily_summary'::text, true\) = 'on'::text/);
    }
  });

  it('ai_index_queue_scan: SELECT-only, plan_migrator-only, open only while the AI index discovery function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'ai_index_queue_scan'`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['ai_index_queue', 'SELECT', '{plan_migrator}'],
    ]);
    expect(rows[0].qual).toMatch(
      /current_setting\('app\.ai_index_scan'::text, true\) = 'on'::text/,
    );
  });

  it('one_os_scan: SELECT-only, plan_migrator-only, open only while the One OS discovery function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'one_os_scan'`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['one_os_connections', 'SELECT', '{plan_migrator}'],
    ]);
    expect(rows[0].qual).toMatch(/current_setting\('app\.one_os_scan'::text, true\) = 'on'::text/);
  });

  it('mcp_admin_*: plan_migrator-only, flag-gated and bound to the acting organization', async () => {
    const { rows } = await su.query(
      `SELECT tablename, policyname, cmd, roles, qual, with_check FROM pg_policies
        WHERE policyname LIKE 'mcp\\_admin\\_%' ORDER BY tablename, policyname`,
    );
    expect(rows.map((r) => [r.tablename, r.policyname, r.cmd, r.roles])).toEqual([
      ['mcp_connections', 'mcp_admin_read', 'SELECT', '{plan_migrator}'],
      ['mcp_connections', 'mcp_admin_revoke', 'UPDATE', '{plan_migrator}'],
      ['mcp_tokens', 'mcp_admin_read', 'SELECT', '{plan_migrator}'],
      ['mcp_tokens', 'mcp_admin_revoke', 'UPDATE', '{plan_migrator}'],
    ]);
    for (const r of rows)
      for (const e of r.cmd === 'UPDATE' ? [r.qual, r.with_check] : [r.qual]) {
        expect(e).toMatch(/current_setting\('app\.mcp_admin'::text, true\) = 'on'::text/);
        expect(e).toMatch(/current_setting\('app\.org_id'::text, true\)/);
      }
  });

  it('ai_usage column privileges: the API settles, the worker only purges content and closes abandoned rows', async () => {
    const { rows } = await su.query(
      `SELECT c.column_name AS col,
              has_column_privilege('plan_app', 'public.ai_usage', c.column_name, 'UPDATE') AS app_u,
              has_column_privilege('plan_worker', 'public.ai_usage', c.column_name, 'UPDATE') AS worker_u,
              has_column_privilege('plan_worker', 'public.ai_usage', c.column_name, 'SELECT') AS worker_s
         FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = 'ai_usage'`,
    );
    const cols = (key: 'app_u' | 'worker_u' | 'worker_s') =>
      rows
        .filter((r) => r[key])
        .map((r) => r.col as string)
        .sort();
    expect(cols('app_u')).toEqual(
      [
        'audit_log_id',
        'completion_tokens',
        'cost_micros',
        'error_code',
        'outcome',
        'output',
        'prompt',
        'prompt_tokens',
        'redactions',
        'settled_at',
        'status',
      ].sort(),
    );
    expect(cols('worker_u')).toEqual(
      [
        'content_purged_at',
        'error_code',
        'outcome',
        'output',
        'prompt',
        'settled_at',
        'status',
      ].sort(),
    );
    // The worker never reads prompts or outputs (it reads the actor only to skip users under a legal hold).
    expect(cols('worker_s')).toEqual(
      [
        'actor_user_id',
        'content_purged_at',
        'created_at',
        'id',
        'organization_id',
        'outcome',
        'status',
      ].sort(),
    );
  });

  it('publishing_scan: SELECT-only, plan_migrator-only, open only while the publishing discovery function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'publishing_scan' ORDER BY tablename`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['publishing_jobs', 'SELECT', '{plan_migrator}'],
    ]);
    expect(rows[0].qual).toMatch(
      /current_setting\('app\.publishing_scan'::text, true\) = 'on'::text/,
    );
  });

  it('metrics_scan: SELECT-only, plan_migrator-only, open only while the metrics discovery function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'metrics_scan' ORDER BY tablename`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['social_metric_pulls', 'SELECT', '{plan_migrator}'],
    ]);
    expect(rows[0].qual).toMatch(/current_setting\('app\.metrics_scan'::text, true\) = 'on'::text/);
  });

  it('inbox_scan: SELECT-only, plan_migrator-only, open only while the inbox discovery function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'inbox_scan' ORDER BY tablename`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['social_accounts', 'SELECT', '{plan_migrator}'],
      ['social_inbox_pulls', 'SELECT', '{plan_migrator}'],
    ]);
    for (const r of rows)
      expect(r.qual).toMatch(/current_setting\('app\.inbox_scan'::text, true\) = 'on'::text/);
  });

  it('competitors_scan: SELECT-only, plan_migrator-only, open only while the competitor discovery function runs', async () => {
    const { rows } = await su.query(
      `SELECT tablename, cmd, roles, qual FROM pg_policies WHERE policyname = 'competitors_scan' ORDER BY tablename`,
    );
    expect(rows.map((r) => [r.tablename, r.cmd, r.roles])).toEqual([
      ['competitor_profiles', 'SELECT', '{plan_migrator}'],
    ]);
    expect(rows[0].qual).toMatch(
      /current_setting\('app\.competitors_scan'::text, true\) = 'on'::text/,
    );
  });

  it('automation policies: plan_migrator-only, open only while their function runs (intake bound to the event org)', async () => {
    const { rows } = await su.query(
      `SELECT tablename, policyname, cmd, roles, qual FROM pg_policies
        WHERE policyname IN ('automation_intake', 'automation_runs_scan', 'automation_timers_scan', 'webhook_hooks_lookup')
        ORDER BY tablename, policyname`,
    );
    expect(rows.map((r) => [r.tablename, r.policyname, r.cmd, r.roles])).toEqual([
      ['webhook_hooks', 'webhook_hooks_lookup', 'SELECT', '{plan_migrator}'],
      ['workflow_runs', 'automation_intake', 'ALL', '{plan_migrator}'],
      ['workflow_runs', 'automation_runs_scan', 'SELECT', '{plan_migrator}'],
      ['workflows', 'automation_intake', 'SELECT', '{plan_migrator}'],
      ['workflows', 'automation_timers_scan', 'SELECT', '{plan_migrator}'],
    ]);
    expect(rows[0].qual).toMatch(
      /current_setting\('app\.webhook_hook_lookup'::text, true\) = 'on'::text/,
    );
    expect(rows[1].qual).toMatch(/current_setting\('app\.automation_intake'::text, true\)/);
    expect(rows[2].qual).toMatch(
      /current_setting\('app\.automation_runs'::text, true\) = 'on'::text/,
    );
    expect(rows[3].qual).toMatch(/current_setting\('app\.automation_intake'::text, true\)/);
    expect(rows[4].qual).toMatch(
      /current_setting\('app\.automation_timers'::text, true\) = 'on'::text/,
    );
  });

  it('workflow versions, webhook receipts and step rows are append-only for plan_app; plan_worker only records timer runs', async () => {
    const { rows } = await su.query(
      `SELECT table_name, privilege_type, string_agg(column_name, ',' ORDER BY column_name) AS cols
         FROM information_schema.column_privileges
        WHERE grantee = 'plan_worker' AND table_name IN ('workflows', 'workflow_versions', 'workflow_runs')
          AND privilege_type IN ('INSERT', 'UPDATE')
        GROUP BY table_name, privilege_type ORDER BY 1, 2`,
    );
    expect(rows.map((r) => [r.table_name, r.privilege_type, r.cols])).toEqual([
      [
        'workflow_runs',
        'INSERT',
        'organization_id,run_as_membership_id,trigger_key,trigger_snapshot,trigger_type,workflow_id,workflow_version_id',
      ],
      ['workflows', 'UPDATE', 'next_fire_at,updated_at,version'],
    ]);
  });

  it('audit_logs only has SELECT and INSERT policies (no UPDATE/DELETE/ALL)', async () => {
    const { rows } = await su.query(
      `SELECT cmd FROM pg_policies WHERE tablename = 'audit_logs' ORDER BY cmd`,
    );
    expect(rows.map((r) => r.cmd)).toEqual(['INSERT', 'SELECT']);
  });
});

describe('plan_app cannot bypass or change the isolation machinery', () => {
  const sqlDenied: [string, string][] = [
    ['disable RLS', 'ALTER TABLE workspaces DISABLE ROW LEVEL SECURITY'],
    ['un-force RLS', 'ALTER TABLE workspaces NO FORCE ROW LEVEL SECURITY'],
    ['drop a policy', 'DROP POLICY tenant_isolation ON workspaces'],
    ['create a permissive policy', 'CREATE POLICY open ON workspaces USING (true)'],
    ['alter a policy', 'ALTER POLICY tenant_isolation ON workspaces USING (true)'],
    ['create a table', 'CREATE TABLE sneaky (id int)'],
    ['drop a table', 'DROP TABLE workspaces'],
    ['truncate a tenant table', 'TRUNCATE workspaces'],
    ['truncate audit_logs', 'TRUNCATE audit_logs'],
    ['become the owner (SET ROLE)', 'SET ROLE plan_migrator'],
    ['become a superuser (SET SESSION AUTHORIZATION)', 'SET SESSION AUTHORIZATION postgres'],
    ['alter its own role attributes', 'ALTER ROLE plan_app BYPASSRLS'],
    ['create a role', 'CREATE ROLE evil SUPERUSER'],
    ['read the migration history', 'SELECT * FROM _prisma_migrations'],
    ['write the migration history', 'DELETE FROM _prisma_migrations'],
    [
      'create a function in public',
      'CREATE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
    ],
    [
      'disable the grant trigger',
      'ALTER TABLE membership_role_grants DISABLE TRIGGER membership_role_grants_scope_check',
    ],
  ];
  it.each(sqlDenied)('cannot %s', async (_name, sql) => {
    const res = await probe(app, { orgId: A.orgId }, sql);
    expect(isError(res), sql).toBe(true);
    expect(['42501', '42P01']).toContain(code(res)); // permission denied (or relation hidden)
  });

  it('GRANT by plan_app is a no-op (warning only): no privilege is gained', async () => {
    const c = await app.connect();
    try {
      await c.query('BEGIN');
      await c.query('GRANT ALL ON audit_logs TO plan_app');
      await expect(c.query(`UPDATE audit_logs SET operation = 'x'`)).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      c.release();
    }
  });

  it('cannot modify the global permission catalogue', async () => {
    for (const sql of [
      `INSERT INTO permissions (key) VALUES ('evil.perm')`,
      `UPDATE permissions SET description = 'x'`,
      `DELETE FROM permissions`,
    ]) {
      expect(code(await probe(app, { orgId: A.orgId }, sql)), sql).toBe('42501');
    }
    const read = await probe(app, {}, `SELECT count(*)::int AS n FROM permissions`);
    expect(!isError(read) && Number(read.rows[0]?.n)).toBeGreaterThan(0);
  });

  it('cannot delete users or organizations; may read/insert/update users', async () => {
    expect(
      code(await probe(app, { orgId: A.orgId }, `DELETE FROM users WHERE id = $1`, [A.userId])),
    ).toBe('42501');
    expect(
      code(
        await probe(app, { orgId: A.orgId }, `DELETE FROM organizations WHERE id = $1`, [A.orgId]),
      ),
    ).toBe('42501');
    const upd = await probe(app, {}, `UPDATE users SET display_name = 'N' WHERE id = $1`, [
      A.userId,
    ]);
    expect(!isError(upd) && upd.rowCount).toBe(1);
  });

  it('SET row_security = off does not expose rows: it errors or returns nothing', async () => {
    const c = await app.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL row_security = off');
      let rows = -1;
      try {
        rows = (await c.query('SELECT * FROM workspaces')).rowCount ?? -1;
      } catch (e) {
        expect((e as pg.DatabaseError).code).toBe('42501');
        return;
      }
      expect(rows).toBe(0);
    } finally {
      await c.query('ROLLBACK').catch(() => undefined);
      c.release();
    }
  });

  it('even with its own org id the audit log cannot be altered, in any tenant', async () => {
    for (const sql of [
      `UPDATE audit_logs SET outcome = 'success'`,
      `DELETE FROM audit_logs`,
      `UPDATE audit_logs SET organization_id = organization_id`,
    ]) {
      expect(code(await probe(app, { orgId: A.orgId, userId: A.userId }, sql)), sql).toBe('42501');
    }
  });

  it('defence in depth: even if UPDATE/DELETE were granted on audit_logs by mistake, RLS still blocks them', async () => {
    await migrator.query('GRANT UPDATE, DELETE ON audit_logs TO plan_app');
    try {
      const upd = await probe(
        app,
        { orgId: A.orgId },
        `UPDATE audit_logs SET operation = 'x' WHERE id = $1`,
        [A.auditId],
      );
      expect(!isError(upd) && upd.rowCount).toBe(0);
      const del = await probe(app, { orgId: A.orgId }, `DELETE FROM audit_logs WHERE id = $1`, [
        A.auditId,
      ]);
      expect(!isError(del) && del.rowCount).toBe(0);
    } finally {
      await migrator.query('REVOKE UPDATE, DELETE ON audit_logs FROM plan_app');
    }
    const row = await inTx(
      app,
      { orgId: A.orgId },
      async (c) =>
        (await c.query('SELECT operation FROM audit_logs WHERE id = $1', [A.auditId])).rows,
    );
    expect(row).toEqual([{ operation: 'org.created' }]);
  });

  it('exact table privileges of plan_app (no more, no less)', async () => {
    const { rows } = await su.query(
      `SELECT c.relname AS t,
              has_table_privilege('plan_app', c.oid, 'SELECT') AS s,
              has_table_privilege('plan_app', c.oid, 'INSERT') AS i,
              has_table_privilege('plan_app', c.oid, 'UPDATE') AS u,
              has_table_privilege('plan_app', c.oid, 'DELETE') AS d,
              has_table_privilege('plan_app', c.oid, 'TRUNCATE') AS tr,
              has_table_privilege('plan_app', c.oid, 'REFERENCES') AS r,
              has_table_privilege('plan_app', c.oid, 'TRIGGER') AS tg
         FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`,
    );
    const dml = (r: Record<string, boolean>) =>
      `${r.s ? 'S' : '-'}${r.i ? 'I' : '-'}${r.u ? 'U' : '-'}${r.d ? 'D' : '-'}`;
    const got = Object.fromEntries(rows.map((r) => [r.t, dml(r)]));
    expect(got).toEqual({
      _prisma_migrations: '----',
      approval_templates: 'SIU-',
      approval_template_versions: 'SI--',
      approval_requests: 'SIU-',
      approval_request_steps: 'SIU-',
      approval_step_approvers: 'SIU-',
      approval_decisions: 'SI--',
      approval_delegations: 'SIU-',
      users: 'SIU-',
      permissions: 'S---',
      organizations: 'SIU-',
      workspaces: 'SIUD',
      departments: 'SIUD',
      teams: 'SIUD',
      memberships: 'SIUD',
      roles: 'SIUD',
      role_permissions: 'SIUD',
      membership_role_grants: 'SIUD',
      invitations: 'SIUD',
      audit_logs: 'SI--',
      outbox_events: 'SIUD',
      projects: 'SIU-',
      project_members: 'SIUD',
      project_phases: 'SIUD',
      milestones: 'SIUD',
      deliverables: 'SIUD',
      project_templates: 'SIUD',
      idempotency_keys: 'SIUD',
      project_task_counters: 'SIU-',
      tasks: 'SIU-',
      task_checklist_items: 'SIUD',
      task_assignees: 'SI-D',
      custom_field_definitions: 'SIU-',
      notifications: 'S---',
      notification_preferences: 'SIUD',
      notification_deliveries: 'S---',
      comments: 'SI--',
      comment_revisions: 'SI--',
      comment_mentions: 'SI--',
      files: 'SI--',
      deliverable_versions: 'SI--',
      budget_expenses: 'SI--',
      budget_lines: 'SIUD',
      change_requests: 'SIU-',
      project_budget_settings: 'SIU-',
      risks: 'SIU-',
      sprint_task_events: 'SI--',
      sprints: 'SIU-',
      task_dependencies: 'SI-D',
      task_status_history: 'SI--',
      task_submission_items: 'SI--',
      task_submissions: 'SI--',
      saved_views: 'SIUD',
      task_templates: 'SIU-',
      task_template_occurrences: 'S---',
      social_accounts: 'SIU-',
      social_oauth_transactions: 'SIUD',
      social_publish_attempts: 'SIU-',
      social_account_locks: 'SIUD',
      social_metrics: 'S---',
      social_metric_pulls: 'S---',
      social_inbox_items: 'S---',
      social_inbox_pulls: 'S---',
      competitor_profiles: 'SI--',
      legal_holds: 'SI--',
      procedure_templates: 'SIU-',
      procedure_template_versions: 'SI--',
      org_role_defaults: 'SIUD',
      project_roles: 'SIUD',
      project_stages: 'SIU-',
      stage_criteria: 'SIU-',
      stage_outputs: 'SIU-',
      tailoring_logs: 'SI--',
      template_recommendations: 'SIU-',
      mcp_tokens: 'SIU-',
      mcp_action_approvals: 'SIUD',
      mcp_connections: 'SIU-',
      project_environments: 'SIUD',
      project_profile_items: 'SIUD',
      content_plan_imports: 'SIUD',
      content_plan_posts: 'SIUD',
      content_plan_channels: 'SIUD',
      content_plan_ideas: 'SIUD',
      content_plan_import_rows: 'SIUD',
      one_os_connections: 'SIUD',
      environment_credentials: 'SIUD',
      competitor_snapshots: 'S---',
      objectives: 'SIU-',
      objective_projects: 'SI-D',
      key_results: 'SIU-',
      key_result_check_ins: 'SI--',
      knowledge_folders: 'SIUD',
      knowledge_documents: 'SIU-',
      time_entries: 'SIU-',
      time_entry_revisions: 'SI--',
      timesheets: 'SIU-',
      timesheet_events: 'SI--',
      timesheet_settings: 'SIU-',
      brands: 'SIU-',
      brand_members: 'SI-D',
      campaigns: 'SIU-',
      media_assets: 'SIU-',
      media_asset_versions: 'SI--',
      content_ideas: 'SIU-',
      content_posts: 'SIU-',
      content_variants: 'SIUD',
      content_media_refs: 'SI-D',
      content_versions: 'SI--',
      client_access_grants: 'SIU-',
      client_shares: 'SIU-',
      client_share_recipients: 'SI--',
      export_jobs: 'SI--',
      report_schedules: 'SIU-',
      report_schedule_recipients: 'SI-D',
      report_schedule_runs: 'S---',
      tenant_settings: 'SIU-',
      tenant_feature_flags: 'SIUD',
      work_schedules: 'SIUD',
      schedule_assignments: 'SI-D',
      holidays: 'SI-D',
      leave_entries: 'SIU-',
      allocations: 'SIUD',
      content_approval_settings: 'SIU-',
      content_approval_files: 'SI--',
      publishing_schedules: 'SIU-',
      publishing_jobs: 'SIU-',
      publishing_job_events: 'SI--',
      ai_policies: 'SIU-',
      ai_usage: 'SI--',
      workflows: 'SIU-',
      workflow_versions: 'SI--',
      workflow_runs: 'SIU-',
      workflow_actions: 'SIU-',
      webhook_hooks: 'SIU-',
      webhook_receipts: 'SI--',
      automation_destinations: 'SIU-',
      support_access_grants: 'SIU-',
      daily_reports: 'SIU-',
      daily_summary_runs: '----',
      ai_proposals: 'SI--',
      chat_channels: 'SI--',
      chat_channel_members: 'SI--',
      chat_messages: 'SI--',
      chat_message_revisions: 'SI--',
      chat_mentions: 'SI--',
      chat_reactions: 'SI-D',
      chat_attachments: 'SI--',
      chat_task_links: 'SI--',
      push_subscriptions: 'SI-D',
      ai_conversations: 'SI--',
      ai_conversation_messages: 'SI--',
      ai_pending_actions: 'SI--',
      embeddings: 'SI-D',
      ai_index_queue: 'S--D',
    });
    for (const r of rows) {
      expect(r.tr, `${r.t} TRUNCATE`).toBe(false);
      expect(r.r, `${r.t} REFERENCES`).toBe(false);
      expect(r.tg, `${r.t} TRIGGER`).toBe(false);
    }
  });

  it('exact table privileges of plan_worker (outbox read/update and the delivery ledger, nothing else)', async () => {
    const { rows } = await su.query(
      `SELECT c.relname AS t,
              has_table_privilege('plan_worker', c.oid, 'SELECT') AS s,
              has_table_privilege('plan_worker', c.oid, 'INSERT') AS i,
              has_table_privilege('plan_worker', c.oid, 'UPDATE') AS u,
              has_table_privilege('plan_worker', c.oid, 'DELETE') AS d,
              has_table_privilege('plan_worker', c.oid, 'TRUNCATE') AS tr,
              has_table_privilege('plan_worker', c.oid, 'REFERENCES') AS r,
              has_table_privilege('plan_worker', c.oid, 'TRIGGER') AS tg
         FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'`,
    );
    const dml = (r: Record<string, boolean>) =>
      `${r.s ? 'S' : '-'}${r.i ? 'I' : '-'}${r.u ? 'U' : '-'}${r.d ? 'D' : '-'}`;
    const got = Object.fromEntries(rows.map((r) => [r.t, dml(r)]));
    expect(got).toEqual({
      _prisma_migrations: '----',
      approval_templates: '----',
      approval_template_versions: '----',
      approval_requests: 'S---',
      approval_request_steps: 'S---',
      approval_step_approvers: 'SI--',
      approval_decisions: 'S---',
      approval_delegations: '----',
      users: '----',
      permissions: '----',
      organizations: '----',
      workspaces: '----',
      departments: '----',
      teams: '----',
      memberships: '----',
      roles: '----',
      role_permissions: '----',
      membership_role_grants: '----',
      invitations: '----',
      audit_logs: '----',
      projects: '----',
      project_task_counters: '----',
      tasks: '----',
      task_checklist_items: '----',
      task_assignees: '----',
      custom_field_definitions: '----',
      project_members: '----',
      project_phases: '----',
      milestones: '----',
      deliverables: '----',
      project_templates: '----',
      outbox_events: 'S-U-',
      idempotency_keys: 'SIUD',
      notifications: 'SI-D',
      notification_preferences: 'S---',
      notification_deliveries: 'SIU-',
      comments: '----',
      comment_revisions: '----',
      comment_mentions: '----',
      files: 'S---',
      deliverable_versions: '----',
      budget_expenses: '----',
      budget_lines: '----',
      change_requests: '----',
      project_budget_settings: '----',
      risks: '----',
      sprint_task_events: '----',
      sprints: '----',
      task_dependencies: '----',
      task_status_history: '----',
      task_submission_items: '----',
      task_submissions: '----',
      saved_views: '----',
      task_templates: '----',
      task_template_occurrences: '----',
      social_accounts: 'S---',
      social_oauth_transactions: '----',
      social_publish_attempts: 'SIU-',
      social_account_locks: 'SIUD',
      social_metrics: 'SI--',
      social_metric_pulls: 'SIU-',
      social_inbox_items: 'SI--',
      social_inbox_pulls: 'SIU-',
      competitor_profiles: 'S---',
      legal_holds: 'S---',
      procedure_templates: '----',
      procedure_template_versions: '----',
      org_role_defaults: '----',
      project_roles: '----',
      project_stages: 'S---',
      stage_criteria: '----',
      stage_outputs: '----',
      tailoring_logs: '----',
      template_recommendations: '----',
      mcp_tokens: '----',
      mcp_action_approvals: '----',
      mcp_connections: '----',
      project_environments: '----',
      project_profile_items: '----',
      content_plan_imports: '----',
      content_plan_posts: '----',
      content_plan_channels: '----',
      content_plan_ideas: '----',
      content_plan_import_rows: '----',
      one_os_connections: '----',
      environment_credentials: '----',
      competitor_snapshots: 'SI--',
      objectives: '----',
      objective_projects: '----',
      key_results: '----',
      key_result_check_ins: '----',
      knowledge_folders: '----',
      knowledge_documents: 'S---',
      time_entries: '----',
      time_entry_revisions: '----',
      timesheets: '----',
      timesheet_events: '----',
      timesheet_settings: '----',
      brands: '----',
      brand_members: '----',
      campaigns: '----',
      media_assets: 'S---',
      media_asset_versions: 'S---',
      content_ideas: '----',
      content_posts: 'S---',
      content_variants: 'S---',
      content_media_refs: 'S---',
      content_versions: 'S---',
      client_access_grants: '----',
      client_shares: '----',
      client_share_recipients: '----',
      export_jobs: 'SIU-',
      report_schedules: 'S---',
      report_schedule_recipients: 'S---',
      report_schedule_runs: 'SI--',
      tenant_settings: 'S---',
      tenant_feature_flags: 'S---',
      work_schedules: '----',
      schedule_assignments: '----',
      holidays: '----',
      leave_entries: '----',
      allocations: '----',
      content_approval_settings: '----',
      content_approval_files: '----',
      publishing_schedules: 'S---',
      publishing_jobs: 'S---',
      publishing_job_events: 'SI--',
      ai_policies: 'S---',
      ai_usage: '----',
      workflows: '----',
      workflow_versions: '----',
      workflow_runs: '----',
      workflow_actions: '----',
      webhook_hooks: '----',
      webhook_receipts: '----',
      automation_destinations: '----',
      support_access_grants: '----',
      daily_reports: '----',
      daily_summary_runs: 'SI--',
      ai_proposals: '----',
      chat_channels: '----',
      chat_channel_members: '----',
      chat_messages: '----',
      chat_message_revisions: '----',
      chat_mentions: '----',
      chat_reactions: '----',
      chat_attachments: '----',
      chat_task_links: '----',
      push_subscriptions: 'S--D',
      ai_conversations: '---D',
      ai_conversation_messages: '---D',
      ai_pending_actions: '---D',
      embeddings: '----',
      ai_index_queue: 'SI--',
    });
    // approvals: the worker only reads, adds escalation approvers, and updates a few columns (see below)
    for (const r of rows) {
      expect(r.tr, `${r.t} TRUNCATE`).toBe(false);
      expect(r.r, `${r.t} REFERENCES`).toBe(false);
      expect(r.tg, `${r.t} TRIGGER`).toBe(false);
    }
  });

  it('plan_worker column-level privileges for the approval timers (the narrowest that fire reminders and escalations)', async () => {
    const { rows } = await su.query(
      `SELECT c.table_name AS t, c.column_name AS col,
              has_column_privilege('plan_worker', format('public.%I', c.table_name), c.column_name, 'UPDATE') AS u,
              has_column_privilege('plan_worker', format('public.%I', c.table_name), c.column_name, 'SELECT') AS s
         FROM information_schema.columns c
        WHERE c.table_schema = 'public'
          AND c.table_name IN ('approval_requests', 'approval_request_steps', 'memberships', 'roles', 'membership_role_grants', 'departments')`,
    );
    const cols = (table: string, key: 'u' | 's') =>
      rows
        .filter((r) => r.t === table && r[key])
        .map((r) => r.col as string)
        .sort();
    expect(cols('approval_requests', 'u')).toEqual(['updated_at', 'version']);
    expect(cols('approval_request_steps', 'u')).toEqual(['escalated_at', 'reminded_at']);
    expect(cols('memberships', 's')).toEqual(
      [
        'department_id',
        'id',
        'organization_id',
        'reports_to_membership_id',
        'status',
        'user_id',
      ].sort(),
    );
    expect(cols('roles', 's')).toEqual(['id', 'is_system', 'key', 'name', 'organization_id']);
    expect(cols('membership_role_grants', 's')).toEqual(
      [
        'id',
        'membership_id',
        'organization_id',
        'revoked_at',
        'role_id',
        'scope_id',
        'scope_type',
      ].sort(),
    );
    expect(cols('departments', 's')).toEqual(['id', 'manager_membership_id', 'organization_id']);
  });

  it('plan_worker has no direct UPDATE on any column of a post (its only write path is plan_content_system_transition)', async () => {
    const { rows } = await su.query(
      `SELECT c.column_name AS col,
              has_column_privilege('plan_worker', 'public.content_posts', c.column_name, 'UPDATE') AS u
         FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.table_name = 'content_posts'`,
    );
    expect(
      rows
        .filter((r) => r.u)
        .map((r) => r.col as string)
        .sort(),
    ).toEqual([]);
  });

  it('plan_worker column-level UPDATE for publishing (job progress and refreshed tokens only, never a target or a status of an account)', async () => {
    const { rows } = await su.query(
      `SELECT c.table_name AS t, c.column_name AS col,
              has_column_privilege('plan_worker', format('public.%I', c.table_name), c.column_name, 'UPDATE') AS u
         FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.table_name IN ('publishing_jobs', 'publishing_schedules', 'social_accounts', 'social_publish_attempts')`,
    );
    const cols = (table: string) =>
      rows
        .filter((r) => r.t === table && r.u)
        .map((r) => r.col as string)
        .sort();
    expect(cols('publishing_jobs')).toEqual(
      [
        'attempt_count',
        'claim_token',
        'claimed_at',
        'finished_at',
        'last_error_code',
        'last_error_message',
        'provider_post_id',
        'provider_url',
        'published_at',
        'reconcile_count',
        'run_at',
        'status',
        'updated_at',
      ].sort(),
    );
    expect(cols('publishing_schedules')).toEqual([]);
    expect(cols('social_accounts')).toEqual(
      [
        'access_token_enc',
        'last_error_code',
        'refresh_token_enc',
        'token_expires_at',
        'updated_at',
      ].sort(),
    );
  });

  it('function privileges: plan_outbox_claim belongs to plan_worker alone, the trigger function to nobody', async () => {
    const { rows } = await su.query(
      `SELECT p.proname,
              has_function_privilege('plan_app', p.oid, 'EXECUTE') AS app,
              has_function_privilege('plan_worker', p.oid, 'EXECUTE') AS worker,
              has_function_privilege('public', p.oid, 'EXECUTE') AS public_
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'plan\\_%' ORDER BY 1`,
    );
    expect(rows).toEqual([
      { proname: 'plan_ai_conversation_owners_due', app: false, worker: true, public_: false },
      { proname: 'plan_ai_enqueue_sources', app: false, worker: true, public_: false },
      { proname: 'plan_ai_index_due', app: true, worker: false, public_: false },
      { proname: 'plan_ai_retention_due', app: false, worker: true, public_: false },
      { proname: 'plan_ai_usage_guard', app: false, worker: false, public_: false },
      { proname: 'plan_approval_decision_guard', app: false, worker: false, public_: false },
      { proname: 'plan_approval_request_guard', app: false, worker: false, public_: false },
      { proname: 'plan_approval_timer_emit', app: false, worker: true, public_: false },
      { proname: 'plan_approval_timers_due', app: false, worker: true, public_: false },
      { proname: 'plan_assert_project_writable', app: true, worker: false, public_: false },
      { proname: 'plan_automation_event_intake', app: false, worker: false, public_: false },
      { proname: 'plan_automation_intake_capped', app: true, worker: false, public_: false },
      { proname: 'plan_automation_runs_due', app: true, worker: false, public_: false },
      { proname: 'plan_automation_timers_due', app: false, worker: true, public_: false },
      { proname: 'plan_bump_version', app: false, worker: false, public_: false },
      { proname: 'plan_chat_retention_due', app: false, worker: true, public_: false },
      { proname: 'plan_chat_retention_purge', app: false, worker: true, public_: false },
      { proname: 'plan_check_grant_scope', app: false, worker: false, public_: false },
      { proname: 'plan_competitors_due', app: false, worker: true, public_: false },
      { proname: 'plan_content_immutable', app: false, worker: false, public_: false },
      { proname: 'plan_content_post_guard', app: false, worker: false, public_: false },
      { proname: 'plan_content_system_transition', app: false, worker: true, public_: false },
      { proname: 'plan_daily_summary_due', app: false, worker: true, public_: false },
      { proname: 'plan_deliverable_version_guard', app: false, worker: false, public_: false },
      {
        proname: 'plan_ensure_content_approval_templates',
        app: true,
        worker: false,
        public_: false,
      },
      { proname: 'plan_ensure_leave_template', app: true, worker: false, public_: false },
      { proname: 'plan_file_retention_due', app: false, worker: true, public_: false },
      { proname: 'plan_file_retention_mark', app: false, worker: true, public_: false },
      { proname: 'plan_files_guard', app: false, worker: false, public_: false },
      { proname: 'plan_generate_recurring_task', app: false, worker: true, public_: false },
      { proname: 'plan_inbox_due', app: false, worker: true, public_: false },
      { proname: 'plan_legal_hold_guard', app: false, worker: false, public_: false },
      { proname: 'plan_mcp_member_access', app: true, worker: false, public_: false },
      { proname: 'plan_mcp_revoke_member_access', app: true, worker: false, public_: false },
      { proname: 'plan_metrics_due', app: false, worker: true, public_: false },
      { proname: 'plan_one_os_due', app: true, worker: false, public_: false },
      { proname: 'plan_organizations_leave_template', app: false, worker: false, public_: false },
      { proname: 'plan_outbox_claim', app: false, worker: true, public_: false },
      { proname: 'plan_procedure_version_immutable', app: false, worker: false, public_: false },
      { proname: 'plan_project_children_writable', app: false, worker: false, public_: false },
      { proname: 'plan_project_row_writable', app: false, worker: false, public_: false },
      { proname: 'plan_provision_leave_template', app: false, worker: false, public_: false },
      {
        proname: 'plan_provision_org_content_templates',
        app: false,
        worker: false,
        public_: false,
      },
      { proname: 'plan_publishing_alert', app: false, worker: true, public_: false },
      { proname: 'plan_publishing_due', app: false, worker: true, public_: false },
      { proname: 'plan_publishing_job_guard', app: false, worker: false, public_: false },
      { proname: 'plan_publishing_lock_post', app: false, worker: true, public_: false },
      { proname: 'plan_publishing_member_grants', app: false, worker: true, public_: false },
      { proname: 'plan_publishing_settle_post', app: true, worker: true, public_: false },
      { proname: 'plan_publishing_stalled_count', app: false, worker: true, public_: false },
      { proname: 'plan_report_runs_stale', app: false, worker: true, public_: false },
      { proname: 'plan_report_schedules_due', app: false, worker: true, public_: false },
      { proname: 'plan_social_account_mark_reauth', app: true, worker: true, public_: false },
      { proname: 'plan_sprint_guard', app: false, worker: false, public_: false },
      { proname: 'plan_support_access_expire', app: false, worker: true, public_: false },
      { proname: 'plan_task_dependency_guard', app: false, worker: false, public_: false },
      { proname: 'plan_task_dependency_immutable', app: false, worker: false, public_: false },
      { proname: 'plan_task_guard', app: false, worker: false, public_: false },
      { proname: 'plan_task_recurrence_due', app: false, worker: true, public_: false },
      { proname: 'plan_task_sprint_guard', app: false, worker: false, public_: false },
      { proname: 'plan_task_states_immutable', app: false, worker: false, public_: false },
      { proname: 'plan_task_submission_guard', app: false, worker: false, public_: false },
      { proname: 'plan_task_submission_item_guard', app: false, worker: false, public_: false },
      { proname: 'plan_time_entry_guard', app: false, worker: false, public_: false },
      { proname: 'plan_time_entry_period_lock', app: false, worker: false, public_: false },
      { proname: 'plan_timesheet_guard', app: false, worker: false, public_: false },
      { proname: 'plan_timesheet_overlap_guard', app: false, worker: false, public_: false },
      { proname: 'plan_webhook_hook_org', app: true, worker: false, public_: false },
    ]);
  });

  it('plan_worker cannot read or write any other table, change policies, or become another role', async () => {
    const denied: [string, string][] = [
      ['read audit logs', 'SELECT * FROM audit_logs'],
      ['read invitations (token hashes)', 'SELECT * FROM invitations'],
      ['read memberships', 'SELECT * FROM memberships'],
      ['read users', 'SELECT * FROM users'],
      [
        'create an outbox event',
        `INSERT INTO outbox_events (organization_id, event_type, payload) VALUES ('${A.orgId}', 'forged', '{}')`,
      ],
      ['delete an outbox event', 'DELETE FROM outbox_events'],
      [
        'write audit logs',
        `INSERT INTO audit_logs (organization_id, operation, resource_type) VALUES ('${A.orgId}', 'x', 'organization')`,
      ],
      ['truncate the ledger', 'TRUNCATE idempotency_keys'],
      ['disable RLS', 'ALTER TABLE outbox_events DISABLE ROW LEVEL SECURITY'],
      ['create a table', 'CREATE TABLE sneaky (id int)'],
      ['become the owner (SET ROLE)', 'SET ROLE plan_migrator'],
      ['become plan_app (SET ROLE)', 'SET ROLE plan_app'],
    ];
    for (const [name, sql] of denied) {
      const res = await probe(worker, { orgId: A.orgId }, sql);
      expect(isError(res), name).toBe(true);
      expect(code(res), name).toBe('42501');
    }
  });

  it('plan_worker without a tenant context sees no outbox or ledger rows (RLS applies to it too)', async () => {
    for (const t of ['outbox_events', 'idempotency_keys']) {
      const res = await probe(worker, {}, `SELECT count(*)::int AS n FROM ${t}`);
      expect(!isError(res) && res.rows[0], t).toEqual({ n: 0 });
    }
  });

  it('plan_app has no CREATE on the schema or database, and cannot execute the trigger function directly', async () => {
    const { rows } = await su.query(
      `SELECT has_schema_privilege('plan_app','public','CREATE') AS sc,
              has_database_privilege('plan_app', current_database(), 'CREATE') AS dbc,
              has_function_privilege('plan_app', 'plan_check_grant_scope()', 'EXECUTE') AS fx`,
    );
    expect(rows[0]).toEqual({ sc: false, dbc: false, fx: false });
  });
});

describe('plan_migrator is also bound by FORCE ROW LEVEL SECURITY', () => {
  it('sees no tenant rows without a context', async () => {
    for (const t of TENANT_TABLES) {
      const res = await probe(migrator, {}, `SELECT count(*)::int AS n FROM ${t}`);
      expect(!isError(res) && res.rows[0], t).toEqual({ n: 0 });
    }
  });

  it('sees only the selected tenant once a context is set', async () => {
    const res = await probe(
      migrator,
      { orgId: A.orgId },
      `SELECT DISTINCT organization_id FROM workspaces`,
    );
    expect(!isError(res) && res.rows).toEqual([{ organization_id: A.orgId }]);
  });
});

describe('integrity constraints', () => {
  const ctx = () => ({ orgId: A.orgId, userId: A.userId });
  const run = (sql: string, params: unknown[] = []) => probe(app, ctx(), sql, params);

  it('rejects mixed-case emails (users, invitations)', async () => {
    expect(
      code(
        await run(
          `INSERT INTO users (oidc_issuer, oidc_subject, email, display_name) VALUES ('i', $1, 'Mixed@Case.test', 'x')`,
          [randomUUID()],
        ),
      ),
    ).toBe('23514');
    expect(
      code(
        await run(
          `INSERT INTO invitations (organization_id, email, role_id, token_hash, expires_at) VALUES ($1, 'Mixed@Case.test', $2, $3, now() + interval '1 day')`,
          [A.orgId, A.roleId, sha256(randomUUID())],
        ),
      ),
    ).toBe('23514');
  });

  it('enforces identity uniqueness per issuer+subject and membership per org+user', async () => {
    const dupUser = await run(
      `INSERT INTO users (oidc_issuer, oidc_subject, email, display_name) VALUES ('http://issuer.test', $1, 'dup@x.test', 'x')`,
      [A.userId],
    );
    expect(code(dupUser)).toBe('23505');
    const dupMember = await run(
      `INSERT INTO memberships (organization_id, user_id) VALUES ($1, $2)`,
      [A.orgId, A.userId],
    );
    expect(code(dupMember)).toBe('23505');
  });

  it('grant shape: organization scope has no scope_id, others require one', async () => {
    const mk = (scope: string, scopeId: string | null) =>
      run(
        `INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type, scope_id) VALUES ($1, $2, $3, $4::scope_type, $5)`,
        [A.orgId, A.otherMembershipId, A.roleId, scope, scopeId],
      );
    expect(code(await mk('organization', randomUUID()))).toBe('23514');
    expect(code(await mk('project', null))).toBe('23514');
    // project scopes must point at a real project (trigger, see projects.int.test.ts); resource scopes are polymorphic
    expect(code(await mk('project', randomUUID()))).toBe('23503');
    const ok = await mk('resource', randomUUID());
    expect(isError(ok) ? String(ok.error) : 'ok').toBe('ok');
  });

  it('only one live grant per membership, role and scope (NULL scope included); revoked ones are history', async () => {
    const insert = (c: pg.PoolClient) =>
      c.query(
        `INSERT INTO membership_role_grants (organization_id, membership_id, role_id, scope_type) VALUES ($1, $2, $3, 'organization')`,
        [A.orgId, A.membershipId, A.roleId],
      );
    // the fixture already holds one live organization-scope grant
    await expect(inTx(app, ctx(), insert)).rejects.toMatchObject({ code: '23505' });
    await inTx(app, ctx(), async (c) => {
      await c.query('UPDATE membership_role_grants SET revoked_at = now() WHERE id = $1', [
        A.grantId,
      ]);
      await insert(c); // allowed once the old one is revoked
      await c.query('ROLLBACK'); // keep the fixture intact
    }).catch(() => undefined);
  });

  it('invitation hygiene: expiry after creation, hash shape, not both accepted and revoked', async () => {
    const mk = (hash: string, expires: string, extra = '') =>
      run(
        `INSERT INTO invitations (organization_id, email, role_id, token_hash, expires_at ${extra ? ', accepted_at, revoked_at' : ''})
         VALUES ($1, 'x@x.test', $2, $3, ${expires} ${extra})`,
        [A.orgId, A.roleId, hash],
      );
    expect(code(await mk(sha256('a'), "now() - interval '1 day'"))).toBe('23514');
    expect(code(await mk('not-a-sha256', "now() + interval '1 day'"))).toBe('23514');
    expect(code(await mk(sha256('b'), "now() + interval '1 day'", ', now(), now()'))).toBe('23514');
    expect(code(await mk(A.inviteHash, "now() + interval '1 day'"))).toBe('23505'); // token hash is globally unique
  });

  it('organization slug format, no self-parent departments, no self-reporting memberships', async () => {
    expect(
      code(await run(`UPDATE organizations SET slug = 'Bad Slug!' WHERE id = $1`, [A.orgId])),
    ).toBe('23514');
    expect(
      code(await run(`UPDATE departments SET parent_id = id WHERE id = $1`, [A.departmentId])),
    ).toBe('23514');
    expect(
      code(
        await run(`UPDATE memberships SET reports_to_membership_id = id WHERE id = $1`, [
          A.membershipId,
        ]),
      ),
    ).toBe('23514');
  });

  it('role_permissions cascade when their role is deleted; a role with grants cannot be deleted', async () => {
    const roleId = randomUUID();
    await inTx(app, ctx(), async (c) => {
      await c.query(
        `INSERT INTO roles (id, organization_id, key, name) VALUES ($1, $2, 'tmp', 'Tmp')`,
        [roleId, A.orgId],
      );
      await c.query(
        `INSERT INTO role_permissions (organization_id, role_id, permission_id) VALUES ($1, $2, $3)`,
        [A.orgId, roleId, A.permissionId],
      );
      await c.query(`DELETE FROM roles WHERE id = $1`, [roleId]);
      const left = await c.query(`SELECT 1 FROM role_permissions WHERE role_id = $1`, [roleId]);
      expect(left.rowCount).toBe(0);
    });
    expect(code(await run(`DELETE FROM roles WHERE id = $1`, [A.roleId]))).toBe('23503');
  });

  it('timestamps are timestamptz (UTC) and ids are database-generated uuids', async () => {
    const { rows } = await su.query(
      `SELECT table_name, column_name, data_type FROM information_schema.columns
        WHERE table_schema = 'public' AND (column_name LIKE '%\\_at' ESCAPE '\\') AND table_name <> '_prisma_migrations'`,
    );
    expect(rows.length).toBeGreaterThan(10);
    for (const r of rows)
      expect(r.data_type, `${r.table_name}.${r.column_name}`).toBe('timestamp with time zone');
    const ids = await su.query(
      `SELECT c.table_name, c.data_type, c.column_default FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.column_name = 'id' AND c.table_name <> '_prisma_migrations'`,
    );
    for (const r of ids.rows) {
      expect(r.data_type, r.table_name).toBe('uuid');
      expect(r.column_default, r.table_name).toMatch(/gen_random_uuid/);
    }
  });
});
