// Builds the SQL of the representative performance dataset (task 4.9). Pure: same input, same statements, so the
// dataset is deterministic (ids are md5-derived from a kind, an org key and a sequence number; no random(), and every
// timestamp is an offset from one anchor date that the run records). Executed by seed.mjs over ONE superuser session
// with session_replication_role = replica (bulk load: triggers and FK triggers off), so every statement below keeps
// the referential and shape rules itself: CHECK constraints and unique indexes still apply and are respected.
//
// The large org is the dev seed's Org A (its roles and owner exist); Org B gets a small share; three extra small
// orgs are created here. Re-running is a no-op (ON CONFLICT DO NOTHING on deterministic ids).
import {
  DEV_ORG_A,
  DEV_ORG_B,
  DEV_OWNER_A_USER,
  SCALES,
  VU_APPROVERS,
  VU_OWNERS,
  deterministicUuid,
  devMembershipId,
  devRoleId,
} from './lib.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const PERF_ORGS = Object.freeze([
  { key: 'a', id: DEV_ORG_A, large: true, existing: true },
  { key: 'b', id: DEV_ORG_B, large: false, existing: true },
  ...['c', 'd', 'e'].map((key) => ({
    key,
    id: deterministicUuid(`perf-org:${key}`),
    large: false,
    existing: false,
  })),
]);

/** Templates the load test uses: k6 submits `perf-generic` requests; the history lives under `perf-seeded`. */
export const PERF_TEMPLATES = Object.freeze({
  generic: { key: 'perf-generic', resourceType: 'perf_item' },
  seeded: { key: 'perf-seeded', resourceType: 'perf_seeded' },
});

const int = (n, name) => {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
  return n;
};
const lit = (s) => `'${String(s).replaceAll("'", "''")}'`;
const uuid = (s) => {
  if (!UUID.test(s)) throw new Error(`not a uuid: ${s}`);
  return `'${s}'::uuid`;
};

/**
 * @param {{ scale: 'full'|'smoke', anchor: string, issuer: string }} opts
 *   anchor: the dataset's "today" (yyyy-mm-dd, UTC); issuer: the OIDC issuer the API trusts (perf users are linked
 *   to Keycloak accounts by e-mail on first login, like any provisional user).
 * @returns {{ label: string, sql: string }[]}
 */
export function buildSeedSteps({ scale, anchor, issuer }) {
  const profile = SCALES[scale];
  if (!profile) throw new Error(`unknown scale "${scale}" (use ${Object.keys(SCALES).join(', ')})`);
  if (!DAY.test(anchor) || Number.isNaN(Date.parse(`${anchor}T00:00:00Z`)))
    throw new Error(`anchor must be yyyy-mm-dd, got "${anchor}"`);
  if (!/^https?:\/\/[A-Za-z0-9.:/_-]+$/.test(issuer)) throw new Error(`bad issuer "${issuer}"`);
  const L = profile.large;
  const S = profile.small;
  for (const [k, v] of Object.entries({ ...L, ...S })) int(v, k);
  if (L.tasksPerProject >= 100_000 || S.tasksPerProject >= 100_000)
    throw new Error('tasksPerProject must stay below 100000 (task id key)');
  if (L.members < VU_OWNERS + VU_APPROVERS + 1)
    throw new Error('the large org needs more members than load-test identities');

  const day0 = `${lit(anchor)}::date`;
  const ts0 = `(${lit(anchor)}::date::timestamptz + interval '12 hours')`;
  const size = (o) => (o.large ? L : S);
  // One VALUES list of every org with its sizes, joined by each statement that spans all orgs.
  const orgs = `(VALUES ${PERF_ORGS.map((o) => {
    const z = size(o);
    return `(${lit(o.key)}, ${uuid(o.id)}, ${z.members}, ${z.projects}, ${z.tasksPerProject}, ${z.auditRows}, ${z.timeEntries})`;
  }).join(', ')}) AS o(k, id, m, np, nt, ar, te)`;
  const A = PERF_ORGS[0];
  const ownerAMembership = devMembershipId(DEV_ORG_A, DEV_OWNER_A_USER);
  const mid = (orgKey, expr) => `pg_temp.pu('membership', ${orgKey}, ${expr})`;
  const proj = (orgKey, expr) => `pg_temp.pu('project', ${orgKey}, ${expr})`;
  const task = (orgKey, p, n) => `pg_temp.pu('task', ${orgKey}, (${p})::bigint * 100000 + (${n}))`;
  const code = (p) => `'PF' || lpad((${p})::text, 4, '0')`;

  // Same shape as the dev seed's change-request template (one step, executive approvers, any one decides).
  const definition = JSON.stringify({
    exceptionOwner: { type: 'person', membershipId: ownerAMembership },
    steps: [
      {
        key: 'review',
        name: 'Review',
        approvers: [{ type: 'role', roleKey: 'executive' }],
        rule: { mode: 'any' },
      },
    ],
  });
  const defSql = `${lit(definition)}::jsonb`;

  const steps = [];
  const step = (label, sql) => steps.push({ label, sql: sql.trim() });

  step(
    'helpers',
    `CREATE OR REPLACE FUNCTION pg_temp.pu(kind text, org text, n bigint) RETURNS uuid
       LANGUAGE sql IMMUTABLE AS $$ SELECT md5('perf:' || kind || ':' || org || ':' || n)::uuid $$`,
  );

  step(
    'organizations',
    `INSERT INTO organizations (id, name, slug)
     VALUES ${PERF_ORGS.filter((o) => !o.existing)
       .map(
         (o) =>
           `(${uuid(o.id)}, ${lit(`Perf Org ${o.key.toUpperCase()}`)}, ${lit(`perf-org-${o.key}`)})`,
       )
       .join(', ')}
     ON CONFLICT DO NOTHING`,
  );

  step(
    'users',
    `INSERT INTO users (id, oidc_issuer, oidc_subject, email, display_name, created_at, updated_at)
     SELECT pg_temp.pu('user', o.k, g), ${lit(issuer)}, pg_temp.pu('user', o.k, g)::text,
            CASE WHEN o.k = 'a' AND g <= ${VU_OWNERS} THEN 'perf-vu-' || lpad(g::text, 2, '0') || '@orga.test'
                 WHEN o.k = 'a' AND g <= ${VU_OWNERS + VU_APPROVERS}
                   THEN 'perf-approver-' || lpad((g - ${VU_OWNERS})::text, 2, '0') || '@orga.test'
                 ELSE 'perf-member-' || o.k || '-' || g || '@perf.test' END,
            'Perf ' || upper(o.k) || ' ' || g, ${ts0} - interval '400 days', ${ts0} - interval '400 days'
       FROM ${orgs}, generate_series(1, o.m) AS g
     ON CONFLICT DO NOTHING`,
  );

  step(
    'memberships',
    `INSERT INTO memberships (id, organization_id, user_id, status, created_at, updated_at)
     SELECT ${mid('o.k', 'g')}, o.id, pg_temp.pu('user', o.k, g), 'active',
            ${ts0} - interval '400 days', ${ts0} - interval '400 days'
       FROM ${orgs}, generate_series(1, o.m) AS g
     ON CONFLICT DO NOTHING`,
  );

  // Role grants exist only where the dev seed created the system roles (Org A, Org B).
  step(
    'role grants',
    `INSERT INTO membership_role_grants (id, organization_id, membership_id, role_id, scope_type, scope_id)
     SELECT pg_temp.pu('grant', o.k, g), o.id, ${mid('o.k', 'g')},
            CASE WHEN o.k = 'a' AND g <= ${VU_OWNERS} THEN ${uuid(devRoleId(DEV_ORG_A, 'owner'))}
                 WHEN o.k = 'a' AND g <= ${VU_OWNERS + VU_APPROVERS} THEN ${uuid(devRoleId(DEV_ORG_A, 'executive'))}
                 WHEN o.k = 'a' THEN ${uuid(devRoleId(DEV_ORG_A, 'employee'))}
                 ELSE ${uuid(devRoleId(DEV_ORG_B, 'employee'))} END,
            'organization', NULL
       FROM ${orgs}, generate_series(1, o.m) AS g
      WHERE o.k IN ('a', 'b')
     ON CONFLICT DO NOTHING`,
  );

  step(
    'projects',
    `INSERT INTO projects (id, organization_id, code, title, owner_membership_id, start_date, target_date, status,
                           visibility, archived_at, created_by_membership_id, created_at, updated_at)
     SELECT ${proj('o.k', 'p')}, o.id, ${code('p')}, 'Perf project ' || p, ${mid('o.k', '1 + (p % o.m)')},
            ${day0} - (p % 300), ${day0} - (p % 300) + 120,
            (CASE WHEN p % 20 = 0 THEN 'archived' WHEN p % 10 = 1 THEN 'delivered' WHEN p % 10 = 2 THEN 'on_hold'
                  WHEN p % 10 = 3 THEN 'draft' ELSE 'active' END)::project_status,
            (CASE WHEN p % 3 = 0 THEN 'org' ELSE 'members' END)::project_visibility,
            CASE WHEN p % 20 = 0 THEN ${ts0} - interval '1 day' END,
            ${mid('o.k', '1 + (p % o.m)')},
            ${ts0} - (p % 365) * interval '1 day', ${ts0} - (p % 365) * interval '1 day'
       FROM ${orgs}, generate_series(1, o.np) AS p
     ON CONFLICT DO NOTHING`,
  );

  step(
    'project members',
    `INSERT INTO project_members (id, organization_id, project_id, membership_id, role)
     SELECT pg_temp.pu('project-member', o.k, p::bigint * 10 + j), o.id, ${proj('o.k', 'p')},
            ${mid('o.k', '1 + ((p + j * 37) % o.m)')},
            (CASE WHEN j = 0 THEN 'manager' ELSE 'contributor' END)::project_member_role
       FROM ${orgs}, generate_series(1, o.np) AS p, generate_series(0, 4) AS j
     ON CONFLICT DO NOTHING`,
  );

  step(
    'task counters',
    `INSERT INTO project_task_counters (organization_id, project_id, last_number)
     SELECT o.id, ${proj('o.k', 'p')}, o.nt FROM ${orgs}, generate_series(1, o.np) AS p
     ON CONFLICT DO NOTHING`,
  );

  // Status mix per task number: 30% completed, 20% todo, 10% each of backlog, in_progress, in_review, blocked,
  // cancelled. Every 10th task (n % 10 = 5) is a subtask of the task before it. 1% soft-deleted.
  step(
    'tasks',
    `INSERT INTO tasks (id, organization_id, project_id, number, code, title, status, priority, parent_id, start_date,
                        due_date, estimate_minutes, tags, completed_at, created_by_membership_id, deleted_at,
                        created_at, updated_at)
     SELECT ${task('o.k', 'p', 'n')}, o.id, ${proj('o.k', 'p')}, n, ${code('p')} || '-' || n,
            'Perf task ' || n || ' of project ' || p,
            (ARRAY['backlog','todo','in_progress','in_review','completed','completed','completed','todo','blocked',
                   'cancelled'])[1 + n % 10]::task_status,
            (ARRAY['low','normal','normal','high','urgent'])[1 + n % 5]::task_priority,
            CASE WHEN n % 10 = 5 THEN ${task('o.k', 'p', 'n - 1')} END,
            NULL, ${day0} + 30 - ((p + n) % 90), 30 + (n % 8) * 30, ARRAY['tag-' || (n % 15)],
            CASE WHEN n % 10 IN (4, 5, 6) THEN ${ts0} - ((p + n) % 60) * interval '1 day' END,
            ${mid('o.k', '1 + (p % o.m)')},
            CASE WHEN n % 100 = 99 THEN ${ts0} - interval '2 days' END,
            ${ts0} - ((p * 7 + n) % 365) * interval '1 day' - n * interval '1 minute',
            ${ts0} - ((p + n) % 30) * interval '1 day'
       FROM ${orgs}, generate_series(1, o.np) AS p, generate_series(1, o.nt) AS n
     ON CONFLICT DO NOTHING`,
  );

  step(
    'task assignees',
    `INSERT INTO task_assignees (organization_id, project_id, task_id, membership_id)
     SELECT o.id, ${proj('o.k', 'p')}, ${task('o.k', 'p', 'n')}, ${mid('o.k', '1 + ((p * 7 + n) % o.m)')}
       FROM ${orgs}, generate_series(1, o.np) AS p, generate_series(1, o.nt) AS n
      WHERE n % 10 <> 0
     ON CONFLICT DO NOTHING`,
  );

  // Audit / activity: 3 of 4 rows are task changes carrying summary.projectId/targetType/targetId (what the project
  // and resource activity feeds read), 1 of 4 a project change. Spread evenly over the year before the anchor.
  // The large org's million rows go in four chunks so the log shows progress.
  const auditChunk = (from, to, filter) =>
    `INSERT INTO audit_logs (id, organization_id, actor_user_id, operation, resource_type, resource_id, summary,
                             outcome, created_at)
     SELECT pg_temp.pu('audit', s.k, s.g), s.id, pg_temp.pu('user', s.k, 1 + s.g % s.m),
            CASE WHEN s.g % 4 = 0 THEN 'project.updated' ELSE 'task.updated' END,
            CASE WHEN s.g % 4 = 0 THEN 'project' ELSE 'task' END,
            CASE WHEN s.g % 4 = 0 THEN ${proj('s.k', 's.pp')} ELSE ${task('s.k', 's.pp', 's.tn')} END,
            CASE WHEN s.g % 4 = 0 THEN jsonb_build_object('projectId', ${proj('s.k', 's.pp')})
                 ELSE jsonb_build_object('projectId', ${proj('s.k', 's.pp')}, 'targetType', 'task',
                                         'targetId', ${task('s.k', 's.pp', 's.tn')}) END,
            'success', ${ts0} - (s.g::bigint * 31536 / greatest(s.ar, 1)) * interval '1000 seconds'
       FROM (SELECT o.k, o.id, o.m, o.ar, g, 1 + g % o.np AS pp, 1 + (g / o.np) % o.nt AS tn
               FROM ${orgs}, generate_series(${from}, ${to}) AS g
              WHERE ${filter} AND g <= o.ar) AS s
     ON CONFLICT DO NOTHING`;
  const chunk = Math.ceil(L.auditRows / 4);
  for (let i = 0; i < 4; i += 1) {
    const from = i * chunk + 1;
    const to = Math.min(L.auditRows, (i + 1) * chunk);
    if (from <= to) step(`audit logs (large org ${i + 1}/4)`, auditChunk(from, to, `o.k = 'a'`));
  }
  step('audit logs (small orgs)', auditChunk(1, S.auditRows, `o.k <> 'a'`));

  step(
    'time entries',
    `INSERT INTO time_entries (id, organization_id, membership_id, project_id, task_id, source, status,
                               duration_minutes, work_date, time_zone, created_at, updated_at)
     SELECT pg_temp.pu('time', s.k, s.g), s.id, ${mid('s.k', '1 + s.g % s.m')}, ${proj('s.k', 's.pp')},
            ${task('s.k', 's.pp', 's.tn')}, 'manual', 'recorded', 15 + s.g % 225, ${day0} - s.g % 120, 'UTC',
            ${ts0} - (s.g % 120) * interval '1 day', ${ts0} - (s.g % 120) * interval '1 day'
       FROM (SELECT o.k, o.id, o.m, g, 1 + g % o.np AS pp, 1 + (g / o.np) % o.nt AS tn
               FROM ${orgs}, generate_series(1, o.te) AS g) AS s
     ON CONFLICT DO NOTHING`,
  );

  // ---- large org only below -------------------------------------------------------------------------------
  const a = lit(A.key);
  const orgA = uuid(A.id);
  const approver = (expr) => mid(a, `${VU_OWNERS} + 1 + (${expr}) % ${VU_APPROVERS}`);
  const submitter = (expr) =>
    mid(a, `${VU_OWNERS + VU_APPROVERS} + 1 + (${expr}) % ${L.members - VU_OWNERS - VU_APPROVERS}`);

  step(
    'approval templates',
    `INSERT INTO approval_templates (id, organization_id, key, name, resource_type, latest_version,
                                     created_by_membership_id)
     VALUES (pg_temp.pu('approval-template', ${a}, 1), ${orgA}, ${lit(PERF_TEMPLATES.generic.key)}, 'Perf generic',
             ${lit(PERF_TEMPLATES.generic.resourceType)}, 1, ${uuid(ownerAMembership)}),
            (pg_temp.pu('approval-template', ${a}, 2), ${orgA}, ${lit(PERF_TEMPLATES.seeded.key)}, 'Perf seeded',
             ${lit(PERF_TEMPLATES.seeded.resourceType)}, 1, ${uuid(ownerAMembership)})
     ON CONFLICT DO NOTHING;
     INSERT INTO approval_template_versions (id, organization_id, template_id, version, definition,
                                             created_by_membership_id)
     VALUES (pg_temp.pu('approval-template-version', ${a}, 1), ${orgA}, pg_temp.pu('approval-template', ${a}, 1), 1,
             ${defSql}, ${uuid(ownerAMembership)}),
            (pg_temp.pu('approval-template-version', ${a}, 2), ${orgA}, pg_temp.pu('approval-template', ${a}, 2), 1,
             ${defSql}, ${uuid(ownerAMembership)})
     ON CONFLICT DO NOTHING`,
  );

  // History: closed (approved) requests; inbox load: pending requests with one active step per approver identity.
  // Pending ids are offset by 10^7 so both ranges share the id derivation.
  const PENDING = 10_000_000;
  step(
    'approval requests',
    `INSERT INTO approval_requests (id, organization_id, template_id, template_version_id, template_version,
                                    template_key, resource_type, resource_id, resource_revision,
                                    submitter_membership_id, status, definition, current_step_index,
                                    closed_by_membership_id, created_at, updated_at, closed_at)
     SELECT pg_temp.pu('approval', ${a}, g), ${orgA}, pg_temp.pu('approval-template', ${a}, 2),
            pg_temp.pu('approval-template-version', ${a}, 2), 1, ${lit(PERF_TEMPLATES.seeded.key)},
            ${lit(PERF_TEMPLATES.seeded.resourceType)}, pg_temp.pu('approval-resource', ${a}, g), 1, ${submitter('g')},
            (CASE WHEN g > ${PENDING} THEN 'pending' ELSE 'approved' END)::approval_request_status, ${defSql},
            CASE WHEN g > ${PENDING} THEN 0 END,
            CASE WHEN g > ${PENDING} THEN NULL ELSE ${approver('g')} END,
            ${ts0} - (g % 365) * interval '1 day', ${ts0} - (g % 365) * interval '1 day',
            CASE WHEN g > ${PENDING} THEN NULL ELSE ${ts0} - (g % 365) * interval '1 day' + interval '3 hours' END
       FROM (SELECT generate_series(1, ${L.approvalsClosed}) AS g
             UNION ALL SELECT generate_series(${PENDING + 1}, ${PENDING + L.approvalsPending})) AS r
     ON CONFLICT DO NOTHING;
     INSERT INTO approval_request_steps (id, organization_id, request_id, step_index, step_key, name, status,
                                         rule_mode, activated_at, due_at, completed_at)
     SELECT pg_temp.pu('approval-step', ${a}, g), ${orgA}, pg_temp.pu('approval', ${a}, g), 0, 'review', 'Review',
            (CASE WHEN g > ${PENDING} THEN 'active' ELSE 'approved' END)::approval_step_status, 'any',
            ${ts0} - (g % 365) * interval '1 day',
            CASE WHEN g > ${PENDING} THEN ${ts0} + interval '3 days' END,
            CASE WHEN g > ${PENDING} THEN NULL ELSE ${ts0} - (g % 365) * interval '1 day' + interval '3 hours' END
       FROM (SELECT generate_series(1, ${L.approvalsClosed}) AS g
             UNION ALL SELECT generate_series(${PENDING + 1}, ${PENDING + L.approvalsPending})) AS r
     ON CONFLICT DO NOTHING;
     INSERT INTO approval_step_approvers (id, organization_id, request_id, step_id, membership_id, source, status,
                                          created_at)
     SELECT pg_temp.pu('approval-approver', ${a}, g), ${orgA}, pg_temp.pu('approval', ${a}, g),
            pg_temp.pu('approval-step', ${a}, g), ${approver('g')}, 'resolved',
            (CASE WHEN g > ${PENDING} THEN 'pending' ELSE 'decided' END)::approval_approver_status,
            ${ts0} - (g % 365) * interval '1 day'
       FROM (SELECT generate_series(1, ${L.approvalsClosed}) AS g
             UNION ALL SELECT generate_series(${PENDING + 1}, ${PENDING + L.approvalsPending})) AS r
     ON CONFLICT DO NOTHING;
     INSERT INTO approval_decisions (id, organization_id, request_id, step_id, approver_membership_id,
                                     actor_membership_id, decision, resource_revision, request_version, rule_result,
                                     created_at)
     SELECT pg_temp.pu('approval-decision', ${a}, g), ${orgA}, pg_temp.pu('approval', ${a}, g),
            pg_temp.pu('approval-step', ${a}, g), ${approver('g')}, ${approver('g')}, 'approve', 1, 1, '{}'::jsonb,
            ${ts0} - (g % 365) * interval '1 day' + interval '3 hours'
       FROM generate_series(1, ${L.approvalsClosed}) AS g
     ON CONFLICT DO NOTHING`,
  );

  const vu1 = mid(a, '1');
  step(
    'brand and social accounts',
    `INSERT INTO brands (id, organization_id, name, timezone, created_by_membership_id)
     VALUES (pg_temp.pu('brand', ${a}, 1), ${orgA}, 'Perf brand', 'UTC', ${vu1})
     ON CONFLICT DO NOTHING;
     INSERT INTO social_accounts (id, organization_id, provider, account_type, provider_account_id, display_name,
                                  status, test_mode, brand_id, connected_by_membership_id)
     SELECT pg_temp.pu('social-account', ${a}, s), ${orgA}, 'mock', 'business', 'perf-account-' || s,
            'Perf account ' || s, 'disconnected', true, pg_temp.pu('brand', ${a}, 1), ${vu1}
       FROM generate_series(1, ${L.socialAccounts}) AS s
     ON CONFLICT DO NOTHING`,
  );

  // Published history: one frozen version + one schedule per post, one job per (schedule, account); 2% failed.
  step(
    'content and publishing history',
    `INSERT INTO content_versions (id, organization_id, post_id, version_no, revision, snapshot, content_hash,
                                   frozen_by_membership_id, created_at)
     SELECT pg_temp.pu('content-version', ${a}, c), ${orgA}, pg_temp.pu('post', ${a}, c), 1, 1,
            jsonb_build_object('title', 'Perf post ' || c), md5('perf-post-' || c) || md5('perf-hash-' || c),
            ${mid(a, `1 + c % ${L.members}`)}, ${ts0} - (c % 90) * interval '1 day' - interval '1 day'
       FROM generate_series(1, ${L.contentPosts}) AS c
     ON CONFLICT DO NOTHING;
     INSERT INTO content_posts (id, organization_id, brand_id, title, status, owner_membership_id, revision,
                                current_version_id, approved_version_id, created_by_membership_id, created_at,
                                updated_at)
     SELECT pg_temp.pu('post', ${a}, c), ${orgA}, pg_temp.pu('brand', ${a}, 1), 'Perf post ' || c, 'published',
            ${mid(a, `1 + c % ${L.members}`)}, 1, pg_temp.pu('content-version', ${a}, c),
            pg_temp.pu('content-version', ${a}, c), ${mid(a, `1 + c % ${L.members}`)},
            ${ts0} - (c % 90) * interval '1 day' - interval '2 days', ${ts0} - (c % 90) * interval '1 day'
       FROM generate_series(1, ${L.contentPosts}) AS c
     ON CONFLICT DO NOTHING;
     INSERT INTO publishing_schedules (id, organization_id, post_id, brand_id, revision, version_id, scheduled_at,
                                       time_zone, local_time, utc_offset_minutes, status, test_mode,
                                       created_by_membership_id, created_at, updated_at)
     SELECT pg_temp.pu('schedule', ${a}, c), ${orgA}, pg_temp.pu('post', ${a}, c), pg_temp.pu('brand', ${a}, 1), 1,
            pg_temp.pu('content-version', ${a}, c), at, 'UTC', to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'),
            0, 'active', true, ${vu1}, at - interval '1 day', at
       FROM (SELECT c, ${ts0} - (c % 90) * interval '1 day' AS at FROM generate_series(1, ${L.contentPosts}) AS c) AS x
     ON CONFLICT DO NOTHING;
     INSERT INTO publishing_jobs (id, organization_id, schedule_id, post_id, brand_id, revision, version_id,
                                  social_account_id, provider, status, run_at, idempotency_key, attempt_count,
                                  provider_post_id, last_error_code, published_at, finished_at, test_mode,
                                  scheduled_by_membership_id, created_at, updated_at)
     SELECT pg_temp.pu('publishing-job', ${a}, c::bigint * 100 + s), ${orgA}, pg_temp.pu('schedule', ${a}, c),
            pg_temp.pu('post', ${a}, c), pg_temp.pu('brand', ${a}, 1), 1, pg_temp.pu('content-version', ${a}, c),
            pg_temp.pu('social-account', ${a}, s), 'mock',
            CASE WHEN (c + s) % 50 = 0 THEN 'failed' ELSE 'published' END, at, 'perf-' || c || '-' || s, 1,
            CASE WHEN (c + s) % 50 = 0 THEN NULL ELSE 'mock-' || c || '-' || s END,
            CASE WHEN (c + s) % 50 = 0 THEN 'provider_rejected' END,
            CASE WHEN (c + s) % 50 = 0 THEN NULL ELSE at + interval '5 seconds' END,
            at + interval '5 seconds', true, ${vu1}, at - interval '1 day', at + interval '5 seconds'
       FROM (SELECT c, ${ts0} - (c % 90) * interval '1 day' AS at FROM generate_series(1, ${L.contentPosts}) AS c) AS x,
            generate_series(1, ${L.socialAccounts}) AS s
     ON CONFLICT DO NOTHING`,
  );

  // Disabled workflows (the outbox intake never matches them) with a run history.
  step(
    'automation',
    `INSERT INTO workflow_versions (id, organization_id, workflow_id, version, definition, published_by_membership_id,
                                    published_at)
     SELECT pg_temp.pu('workflow-version', ${a}, w), ${orgA}, pg_temp.pu('workflow', ${a}, w), 1, '{}'::jsonb, ${vu1},
            ${ts0} - interval '200 days'
       FROM generate_series(1, ${L.workflows}) AS w
     ON CONFLICT DO NOTHING;
     INSERT INTO workflows (id, organization_id, name, definition, enabled, latest_version, current_version_id,
                            trigger_type, trigger_event_type, run_as_membership_id, created_by_membership_id,
                            created_at, updated_at)
     SELECT pg_temp.pu('workflow', ${a}, w), ${orgA}, 'Perf workflow ' || w, '{}'::jsonb, false, 1,
            pg_temp.pu('workflow-version', ${a}, w), 'event', 'task.updated', ${vu1}, ${vu1},
            ${ts0} - interval '200 days', ${ts0} - interval '200 days'
       FROM generate_series(1, ${L.workflows}) AS w
     ON CONFLICT DO NOTHING;
     INSERT INTO workflow_runs (id, organization_id, workflow_id, workflow_version_id, run_as_membership_id, status,
                                trigger_type, trigger_key, correlation_id, idempotency_root, attempts, started_at,
                                finished_at, created_at, updated_at)
     SELECT pg_temp.pu('workflow-run', ${a}, r), ${orgA}, pg_temp.pu('workflow', ${a}, 1 + r % ${L.workflows}),
            pg_temp.pu('workflow-version', ${a}, 1 + r % ${L.workflows}), ${vu1},
            CASE WHEN r % 20 = 0 THEN 'failed' ELSE 'succeeded' END, 'event', 'perf-' || r, 'wfr-perf-' || r,
            pg_temp.pu('workflow-idempotency', ${a}, r), 1, at, at + interval '2 seconds', at, at + interval '2 seconds'
       FROM (SELECT r, ${ts0} - (r::bigint * 15552 / ${Math.max(L.workflowRuns, 1)}) * interval '1000 seconds' AS at
               FROM generate_series(1, ${L.workflowRuns}) AS r) AS x
     ON CONFLICT DO NOTHING`,
  );

  step(
    'notifications',
    `INSERT INTO notifications (id, organization_id, recipient_user_id, event_type, category, dedup_key, title, link,
                                resource_type, created_at, read_at)
     SELECT pg_temp.pu('notification', ${a}, n), ${orgA}, pg_temp.pu('user', ${a}, 1 + n % ${L.members}),
            'task.assigned', 'tasks', 'perf-' || n, jsonb_build_object('en', 'Perf notification ' || n), '/my-work',
            'task', ${ts0} - (n % 180) * interval '1 day' - n * interval '1 second',
            CASE WHEN n % 3 <> 0 THEN ${ts0} - (n % 180) * interval '1 day' + interval '1 hour' END
       FROM generate_series(1, ${L.notifications}) AS n
     ON CONFLICT DO NOTHING`,
  );

  // Delivered outbox history (dispatched): the pending/claim indexes must stay fast with a long tail behind them.
  step(
    'outbox history',
    `INSERT INTO outbox_events (id, organization_id, event_type, payload, attempts, created_at, available_at,
                                dispatched_at)
     SELECT pg_temp.pu('outbox', ${a}, e), ${orgA}, 'task.updated', '{}'::jsonb, 1, at, at, at + interval '1 second'
       FROM (SELECT e, ${ts0} - (e::bigint * 15552 / ${Math.max(L.outboxEvents, 1)}) * interval '1000 seconds' AS at
               FROM generate_series(1, ${L.outboxEvents}) AS e) AS x
     ON CONFLICT DO NOTHING`,
  );

  // VACUUM as well: a long-lived database has its visibility map set by autovacuum, which index-only scans rely on.
  step('vacuum analyze', 'VACUUM (ANALYZE)');
  return steps;
}

/** Row counts the seed is expected to produce per org (used by the run summary and the unit test). */
export function expectedCounts(scale) {
  const { large: L, small: S } = SCALES[scale];
  const smallOrgs = PERF_ORGS.length - 1;
  return {
    tasks: L.projects * L.tasksPerProject + smallOrgs * S.projects * S.tasksPerProject,
    projects: L.projects + smallOrgs * S.projects,
    auditRows: L.auditRows + smallOrgs * S.auditRows,
    timeEntries: L.timeEntries + smallOrgs * S.timeEntries,
    members: L.members + smallOrgs * S.members,
    publishingJobs: L.contentPosts * L.socialAccounts,
    approvals: L.approvalsClosed + L.approvalsPending,
  };
}
