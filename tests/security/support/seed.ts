/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash, randomUUID } from 'node:crypto';
import type { ActingClient, ApiResponse } from '@plan/testing';
import { withSystem } from '@plan/database';
import { suQuery, type World } from './world.js';

/**
 * Fills Org A with at least one row of every tenant table the API can reach, the way a real tenant gets them: through
 * the API as Org A's own people. A handful of rows that only a provider, the worker or a running workflow produce
 * are inserted directly in Org A's tenant context. Every step is independent and recorded: a failing step does not
 * stop the others, `seedFailures` reports it, and the tables it would have filled show up as "no fixture".
 */
export interface Seeded {
  failures: { step: string; error: string }[];
  ids: Record<string, string>;
}

const v1 = (p: string): string => `/api/v1/${p}`;
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

function ok(res: ApiResponse<unknown>, what: string): any {
  if (res.status < 200 || res.status > 299)
    throw new Error(`${what}: HTTP ${res.status} ${res.text.slice(0, 300)}`);
  return res.body as any;
}

const DOC = {
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'security probe' }] }],
};

/** Runs one statement as the worker role in `orgId`'s tenant context, the way the worker writes. */
async function asWorker(
  w: World,
  orgId: string,
  sql: string,
  params: unknown[],
  userId?: string,
): Promise<void> {
  const c = await w.su.connect();
  try {
    await c.query('BEGIN');
    await c.query('SET LOCAL ROLE plan_worker');
    await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
    if (userId) await c.query(`SELECT set_config('app.user_id', $1, true)`, [userId]);
    await c.query(sql, params);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

export async function seedOrgA(w: World): Promise<Seeded> {
  const A = w.fx.orgA;
  const m = A.memberships;
  const failures: Seeded['failures'] = [];
  const ids: Record<string, string> = {};
  const as = (role: keyof typeof A.users): ActingClient => w.as(A.users[role], A.id);
  const owner = as('owner');
  const step = async (name: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (e) {
      failures.push({ step: name, error: (e as Error).message });
    }
  };
  const need = (...keys: string[]): void => {
    for (const k of keys) if (!ids[k]) throw new Error(`prerequisite ${k} missing`);
  };

  // ---- people, roles, invitations -------------------------------------------------------------------------
  await step('custom role', async () => {
    const perms = ok(await owner.get(v1('permissions')), 'permissions');
    const key = (perms.items ?? perms.permissions ?? perms)[0]?.key ?? 'project.read';
    ids.role = ok(
      await owner.post(v1('roles'), { name: 'Sec probe', permissions: [key] }),
      'role',
    ).id;
  });
  await step('invitation', async () => {
    ids.invitation = (await w.factories.invitation(A.id, { roleKey: 'employee' })).invitation.id;
  });
  await step('department + team', async () => {
    ids.department = ok(await owner.post(v1('departments'), { name: 'Sec dept' }), 'dept').id;
    ids.team = ok(
      await owner.post(v1('teams'), { name: 'Sec team', departmentId: ids.department }),
      'team',
    ).id;
  });

  // ---- projects and work ----------------------------------------------------------------------------------
  await step('project', async () => {
    const p = ok(
      await owner.post(v1('projects'), {
        title: 'Security project',
        code: 'SECA',
        ownerMembershipId: m.owner.id,
        startDate: '2026-01-01',
        targetDate: '2027-12-31',
        currency: 'EGP',
        budget: '1000.00',
        members: [
          { membershipId: m.employee.id, role: 'contributor' },
          { membershipId: m.client.id, role: 'client_guest' },
        ],
        phases: [{ name: 'Phase 1' }],
        milestones: [{ name: 'Milestone 1', dueDate: '2026-06-01', phaseIndex: 0 }],
        deliverables: [{ name: 'Deliverable 1' }],
      }),
      'project',
    );
    ids.project = p.id;
    const full = ok(await owner.get(v1(`projects/${p.id}`)), 'project detail');
    ids.milestone = full.milestones?.[0]?.id;
    ids.deliverable = full.deliverables?.[0]?.id;
    ids.phase = full.phases?.[0]?.id;
    ok(
      await owner.post(v1(`projects/${p.id}/transitions`), {
        to: 'active',
        expectedVersion: full.version,
      }),
      'activate',
    );
  });
  await step('tasks', async () => {
    need('project');
    const t1 = ok(
      await owner.post(v1(`projects/${ids.project}/tasks`), {
        title: 'Sec task 1',
        status: 'todo',
        assigneeMembershipIds: [m.employee.id],
        checklist: ['check'],
      }),
      'task1',
    );
    const t2 = ok(
      await owner.post(v1(`projects/${ids.project}/tasks`), { title: 'Sec task 2' }),
      'task2',
    );
    ids.task = t1.id;
    ids.task2 = t2.id;
    ok(await owner.post(v1(`tasks/${t2.id}/dependencies`), { predecessorId: t1.id }), 'dependency');
    ok(await owner.post(v1(`tasks/${t1.id}/checklist`), { text: 'more' }), 'checklist');
  });
  await step('custom field', async () => {
    need('project');
    ok(
      await owner.post(v1(`projects/${ids.project}/custom-fields`), {
        key: 'sec_field',
        label: 'Sec',
        type: 'text',
      }),
      'custom field',
    );
  });
  await step('sprint', async () => {
    need('project');
    ids.sprint = ok(
      await owner.post(v1(`projects/${ids.project}/sprints`), {
        name: 'Sprint 1',
        startDate: '2026-06-01',
        endDate: '2026-06-14',
      }),
      'sprint',
    ).id;
  });
  await step('risk', async () => {
    need('project');
    ok(
      await owner.post(v1(`projects/${ids.project}/risks`), {
        title: 'Sec risk',
        probability: 2,
        impact: 2,
        ownerMembershipId: m.owner.id,
      }),
      'risk',
    );
  });
  await step('change request', async () => {
    need('project');
    ok(
      await owner.post(v1(`projects/${ids.project}/change-requests`), { title: 'Sec CR' }),
      'change request',
    );
  });
  await step('saved view', async () => {
    need('project');
    ok(
      await owner.post(v1(`projects/${ids.project}/saved-views`), {
        name: 'Sec view',
        filters: {},
        shared: true,
      }),
      'saved view',
    );
  });
  await step('budget', async () => {
    need('project');
    ok(
      await owner.put(v1(`projects/${ids.project}/budget/settings`), { currency: 'EGP' }),
      'settings',
    );
    const line = ok(
      await owner.post(v1(`projects/${ids.project}/budget/lines`), {
        name: 'Line',
        planned: '100.00',
      }),
      'line',
    );
    const lineId = line.lines?.find((l: any) => l.name === 'Line')?.id ?? line.id;
    ok(await owner.post(v1(`budget/lines/${lineId}/expenses`), { amount: '10.00' }), 'expense');
  });
  await step('comment', async () => {
    need('task');
    const c = ok(
      await owner.post(v1('comments'), { resourceType: 'task', resourceId: ids.task, body: DOC }),
      'comment',
    );
    ok(
      await owner.patch(v1(`comments/${c.id}`), {
        body: DOC,
        expectedVersion: c.version ?? 1,
      }),
      'comment edit',
    );
  });
  await step('project template', async () => {
    ok(
      await owner.post(v1('project-templates'), {
        name: 'Sec template',
        definition: { phases: [{ name: 'P' }] },
      }),
      'template',
    );
  });
  await step('client access', async () => {
    need('project', 'milestone', 'deliverable');
    ok(
      await owner.post(v1(`projects/${ids.project}/client-access/grants`), {
        membershipId: m.client.id,
      }),
      'grant',
    );
    ok(
      await owner.put(v1(`projects/${ids.project}/client-access/shares`), {
        resourceType: 'milestone',
        resourceId: ids.milestone,
      }),
      'share',
    );
  });

  // ---- files (real object store) -------------------------------------------------------------------------
  await step('files', async () => {
    need('project', 'deliverable');
    for (const target of [
      { resourceType: 'project', resourceId: ids.project! },
      { resourceType: 'deliverable', resourceId: ids.deliverable! },
      ...(ids.task ? [{ resourceType: 'task', resourceId: ids.task }] : []),
    ]) {
      const bytes = Buffer.from(`security probe ${randomUUID()}`);
      const ticket = ok(
        await owner.post(v1('files/uploads'), {
          ...target,
          fileName: 'probe.txt',
          mimeType: 'text/plain',
          sizeBytes: bytes.length,
          sha256: sha(bytes),
        }),
        'upload intent',
      );
      const put = await fetch(ticket.upload.url, {
        method: 'PUT',
        headers: ticket.upload.headers,
        body: new Uint8Array(bytes),
      });
      if (!put.ok) throw new Error(`object store PUT ${put.status}`);
      const done = ok(await owner.post(v1(`files/${ticket.file.id}/complete`), {}), 'complete');
      ids[`file_${target.resourceType}`] = done.id;
      // The scan belongs to the worker (ClamAV): the verdict is recorded the way it would be.
      await asWorker(
        w,
        A.id,
        `UPDATE files SET status = 'clean', scanned_at = now() WHERE id = $1::uuid`,
        [done.id],
      );
    }
  });

  // ---- task life cycle, sprint, mentions, shares, settings ---------------------------------------------------
  await step('task transition + submission', async () => {
    need('task');
    const emp = as('employee');
    const t = ok(await emp.get(v1(`tasks/${ids.task}`)), 'task detail');
    const moved = ok(
      await emp.post(v1(`tasks/${ids.task}/transitions`), {
        to: 'in_progress',
        expectedVersion: t.version,
      }),
      'transition',
    );
    ok(
      await emp.post(v1(`tasks/${ids.task}/submit`), {
        expectedVersion: moved.version ?? t.version + 1,
        note: 'probe',
        fileIds: ids.file_task ? [ids.file_task] : [],
      }),
      'submit',
    );
  });
  await step('sprint membership', async () => {
    need('task2', 'sprint');
    const t = ok(await owner.get(v1(`tasks/${ids.task2}`)), 'task2 detail');
    ok(
      await owner.post(v1(`projects/${ids.project}/backlog/move`), {
        taskId: ids.task2,
        expectedVersion: t.version,
        sprintId: ids.sprint,
        afterTaskId: null,
      }),
      'sprint move',
    );
  });
  await step('mention comment', async () => {
    need('task');
    ok(
      await owner.post(v1('comments'), {
        resourceType: 'task',
        resourceId: ids.task,
        body: {
          type: 'doc',
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'mention', attrs: { id: A.users.employee.id, label: 'E' } }],
            },
          ],
        },
      }),
      'mention',
    );
  });
  await step('named share', async () => {
    need('project', 'deliverable');
    ok(
      await owner.put(v1(`projects/${ids.project}/client-access/shares`), {
        resourceType: 'deliverable',
        resourceId: ids.deliverable,
        audience: 'named',
        membershipIds: [m.client.id],
      }),
      'named share',
    );
  });
  await step('tenant settings + flags', async () => {
    ok(await owner.patch(v1('settings'), { notificationDigestHour: 7 }), 'settings');
    ok(
      await owner.patch(v1('settings/feature-flags'), { flags: { automation: true, chat: true } }),
      'flags',
    );
  });
  await step('chat', async () => {
    const channel = ok(
      await owner.post(v1('chat/channels'), { name: 'sec-private', visibility: 'private' }),
      'channel',
    );
    const me = w.fx.orgA.users.owner.id;
    const say = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Sec chat message' }] }],
    };
    const msg = ok(
      await owner.post(v1(`chat/channels/${channel.id}/messages`), {
        body: say,
        clientId: '0b8f8f52-52a8-4f0c-8f0e-1d2c3b4a5968',
      }),
      'message',
    );
    ok(
      await owner.patch(v1(`chat/messages/${msg.id}`), { body: say, expectedVersion: 1 }),
      'message edit',
    );
    // Nobody is notified of their own mention, so the row is written directly.
    await suQuery(
      w,
      `INSERT INTO chat_mentions (organization_id, channel_id, message_id, mentioned_user_id, seq)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 1)`,
      [w.fx.orgA.id, channel.id, msg.id, me],
    );
    ok(await owner.post(v1(`chat/messages/${msg.id}/reactions`), { emoji: '👍' }), 'reaction');
    ok(
      await owner.post(v1('notifications/push/subscriptions'), {
        endpoint: 'https://fcm.googleapis.com/fcm/send/sec-seed',
        p256dh:
          'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      }),
      'push subscription',
    );
    // The row alone is what the isolation checks need; uploading to a conversation has its own test.
    need('file_project');
    await suQuery(
      w,
      `INSERT INTO chat_attachments (organization_id, channel_id, message_id, file_id, position)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 0)`,
      [w.fx.orgA.id, channel.id, msg.id, ids.file_project],
    );
    need('project');
    ok(
      await owner.post(v1(`chat/messages/${msg.id}/tasks`), {
        projectId: ids.project,
        title: 'Sec task from chat',
      }),
      'task from a message',
    );
  });

  // ---- goals, knowledge ----------------------------------------------------------------------------------
  await step('goals', async () => {
    need('project');
    const o = ok(
      await owner.post(v1('goals/objectives'), {
        title: 'Sec objective',
        projectIds: [ids.project],
        periodStart: '2026-01-01',
        periodEnd: '2026-12-31',
      }),
      'objective',
    );
    const kr = ok(
      await owner.post(v1(`goals/objectives/${o.id}/key-results`), {
        title: 'KR',
        targetValue: 10,
      }),
      'key result',
    );
    ok(
      await owner.patch(v1(`goals/objectives/${o.id}`), {
        expectedVersion: o.version ?? 1,
        status: 'active',
      }),
      'activate objective',
    );
    ok(await owner.post(v1(`goals/key-results/${kr.id}/check-ins`), { value: 5 }), 'check-in');
  });
  await step('knowledge', async () => {
    const f = ok(await owner.post(v1('knowledge/folders'), { name: 'Sec folder' }), 'folder');
    ok(
      await owner.post(v1('knowledge/documents'), { title: 'Sec doc', folderId: f.id, body: DOC }),
      'document',
    );
  });

  // ---- capacity, time ------------------------------------------------------------------------------------
  await step('capacity', async () => {
    need('project');
    const days = [1, 2, 3, 4, 5].map((weekday) => ({
      weekday,
      startMinute: 540,
      endMinute: 1020,
      breakMinutes: 60,
    }));
    const s = ok(
      await owner.post(v1('capacity/schedules'), { name: 'Sec hours', timeZone: 'UTC', days }),
      'schedule',
    );
    ok(
      await owner.post(v1('capacity/assignments'), {
        membershipId: m.employee.id,
        scheduleId: s.id,
        effectiveFrom: '2026-01-01',
      }),
      'assignment',
    );
    ok(
      await owner.post(v1('capacity/allocations'), {
        membershipId: m.employee.id,
        projectId: ids.project,
        startDate: '2026-06-01',
        endDate: '2026-06-30',
        unit: 'percent',
        amount: 50,
      }),
      'allocation',
    );
    ok(
      await owner.post(v1('capacity/holidays'), { date: '2026-12-25', name: 'Holiday' }),
      'holiday',
    );
    ok(
      await owner.post(v1('capacity/leave'), {
        membershipId: m.employee.id,
        startDate: '2026-08-02',
        endDate: '2026-08-03',
        kind: 'annual',
      }),
      'leave',
    );
  });
  await step('time + timesheet', async () => {
    need('project', 'task');
    const emp = as('employee');
    ok(
      await emp.post(v1('time/entries'), {
        taskId: ids.task,
        workDate: '2026-06-02',
        durationMinutes: 60,
        timeZone: 'UTC',
      }),
      'time entry',
    );
    ok(await owner.put(v1('timesheets/settings'), { period: 'weekly' }), 'timesheet settings');
    ok(
      await owner.post(v1('approvals/templates'), {
        key: `sec-ts-${Date.now().toString(36)}`,
        name: 'Sec timesheet approval',
        resourceType: 'timesheet',
        definition: {
          exceptionOwner: { type: 'person', membershipId: m.owner.id },
          steps: [
            {
              key: 'manager',
              name: 'Manager',
              approvers: [{ type: 'person', membershipId: m.owner.id }],
            },
          ],
        },
      }),
      'timesheet template',
    );
    ok(await emp.post(v1('timesheets/period/2026-06-02/submit'), {}), 'timesheet');
  });

  // ---- approvals ------------------------------------------------------------------------------------------
  await step('approval template + delegation', async () => {
    ok(
      await owner.post(v1('approvals/templates'), {
        key: `sec-${Date.now().toString(36)}`,
        name: 'Sec approval',
        resourceType: 'task',
        definition: {
          exceptionOwner: { type: 'person', membershipId: m.owner.id },
          steps: [
            {
              key: 'manager',
              name: 'Manager',
              approvers: [{ type: 'person', membershipId: m.team_lead.id }],
            },
          ],
        },
      }),
      'approval template',
    );
    ok(
      await as('department_manager').post(v1('approvals/delegations'), {
        delegateMembershipId: m.team_lead.id,
        endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      }),
      'delegation',
    );
  });

  // ---- brands, content, social, publishing -----------------------------------------------------------------
  await step('brand + campaign + idea + media', async () => {
    const mm = as('marketing_manager');
    const brand = ok(
      await mm.post(v1('brands'), { name: 'Sec brand', timezone: 'Africa/Cairo' }),
      'brand',
    );
    ids.brand = brand.id;
    ok(
      await mm.post(v1(`brands/${brand.id}/members`), { membershipId: m.publisher.id }),
      'brand member',
    );
    ok(
      await mm.post(v1('campaigns'), {
        brandId: brand.id,
        name: 'Sec campaign',
        startDate: '2026-06-01',
        endDate: '2026-06-30',
      }),
      'campaign',
    );
    ok(await mm.post(v1('content/ideas'), { brandId: brand.id, title: 'Sec idea' }), 'idea');
    const asset = ok(
      await mm.post(v1('content/media'), { brandId: brand.id, name: 'Sec image', kind: 'image' }),
      'media',
    );
    const fileId = randomUUID();
    await w.inOrg(A.id, async (tx) => {
      await tx.$executeRaw`INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at, completed_at)
        VALUES (${fileId}::uuid, ${A.id}::uuid, ${m.marketing_manager.id}::uuid, 'media_asset', ${asset.id}::uuid, 'sec.png', 'image/png', 'image/png', 10, ${'c'.repeat(64)}, ${`sec/${fileId}`}, 'clean', now(), now(), now())`;
      await tx.$executeRaw`INSERT INTO media_asset_versions (organization_id, asset_id, version_no, file_id, created_by_membership_id)
        VALUES (${A.id}::uuid, ${asset.id}::uuid, 1, ${fileId}::uuid, ${m.marketing_manager.id}::uuid)`;
    });
    ok(
      await mm.put(v1(`content/brands/${brand.id}/approval-settings`), {
        templateKey: null,
        brandApprovalRequired: false,
        clientApprovalRequired: false,
      }),
      'approval settings',
    );
  });
  await step('social account', async () => {
    need('brand');
    const start = ok(
      await owner.post(v1('social/accounts/connect'), { provider: 'mock', loginHint: 'sec-acct' }),
      'connect',
    );
    const redirect = await fetch(start.authorizationUrl, { redirect: 'manual' });
    const loc = new URL(redirect.headers.get('location') ?? '');
    const acct = ok(
      await owner.post(v1('social/accounts/callback'), {
        code: loc.searchParams.get('code'),
        state: loc.searchParams.get('state'),
      }),
      'callback',
    );
    ids.socialAccount = acct.id;
    ok(
      await owner.patch(v1(`social/accounts/${acct.id}`), {
        expectedVersion: acct.version,
        brandId: ids.brand,
      }),
      'assign brand',
    );
    // Already linked by the brandId above on most setups; the explicit link is harmless when it is not.
    await owner.post(v1(`brands/${ids.brand}/accounts`), { socialAccountId: acct.id });
  });
  await step('content post + approval + schedule', async () => {
    need('brand', 'socialAccount');
    const created = ok(
      await owner.post(v1('content/posts'), {
        brandId: ids.brand,
        title: 'Sec post',
        caption: 'Security probe',
        variants: [{ socialAccountId: ids.socialAccount }],
      }),
      'post',
    );
    ids.post = created.id;
    const sub = ok(await owner.post(v1(`content/posts/${created.id}/submit`), {}), 'submit');
    const reqs = ok(await owner.get(v1(`content/posts/${created.id}/approvals`)), 'post approvals');
    const requestId = reqs.items?.[0]?.requestId;
    if (requestId) {
      for (const role of ['team_lead', 'marketing_manager'] as const)
        ok(
          await as(role).post(v1(`approvals/requests/${requestId}/decisions`), {
            decision: 'approve',
            resourceRevision: sub.revision,
          }),
          `decision ${role}`,
        );
    }
    const post = ok(await owner.get(v1(`content/posts/${created.id}`)), 'post detail');
    ok(
      await as('publisher').post(v1(`publishing/posts/${post.id}/schedules`), {
        versionId: post.approvedVersionId,
        expectedRevision: post.revision,
        localTime: '2030-06-01T10:00',
      }),
      'schedule',
    );
  });
  await step('second content post (pending approval)', async () => {
    need('brand', 'socialAccount');
    const created = ok(
      await owner.post(v1('content/posts'), {
        brandId: ids.brand,
        title: 'Sec post 2',
        caption: 'Security probe 2',
        variants: [{ socialAccountId: ids.socialAccount }],
      }),
      'post2',
    );
    ok(await owner.post(v1(`content/posts/${created.id}/submit`), {}), 'submit2');
  });

  // ---- fix wave 2 and phase 4 tables: written directly (shape of the owning service/worker) ----------------
  await step('wave 2 rows', async () => {
    need('project', 'task', 'brand', 'socialAccount');
    const vec = `[${new Array(768).fill(0).join(',')}]`;
    const one = async (key: string, sql: string, params: unknown[]): Promise<void> => {
      const rows = await w.inOrg(A.id, (tx) =>
        tx.$queryRawUnsafe<{ id: string }[]>(sql + ' RETURNING "id"', ...params),
      );
      ids[key] = rows[0]!.id;
    };
    // Tables keyed by their natural key (no id column): plain insert.
    const keyless = (sql: string, params: unknown[]): Promise<number> =>
      w.inOrg(A.id, (tx) => tx.$executeRawUnsafe(sql, ...params));
    await one(
      'taskTemplate',
      `INSERT INTO task_templates (organization_id, project_id, name, blueprint, created_by_membership_id)
       VALUES ($1::uuid, $2::uuid, 'Sec template', '{"title":"Sec"}'::jsonb, $3::uuid)`,
      [A.id, ids.project, m.owner.id],
    );
    await one(
      'taskTemplateOccurrence',
      `INSERT INTO task_template_occurrences (organization_id, template_id, occurrence_key, scheduled_for, outcome)
       VALUES ($1::uuid, $2::uuid, '2026-06-01', now(), 'skipped')`,
      [A.id, ids.taskTemplate],
    );
    await one(
      'dailyReport',
      `INSERT INTO daily_reports (organization_id, membership_id, report_date)
       VALUES ($1::uuid, $2::uuid, DATE '2026-06-01')`,
      [A.id, m.employee.id],
    );
    await one(
      'dailySummaryRun',
      `INSERT INTO daily_summary_runs (organization_id, local_date) VALUES ($1::uuid, DATE '2026-06-01')`,
      [A.id],
    );
    await one(
      'legalHold',
      `INSERT INTO legal_holds (organization_id, scope, project_id, reason, placed_by_membership_id)
       VALUES ($1::uuid, 'project', $2::uuid, 'Sec hold', $3::uuid)`,
      [A.id, ids.project, m.owner.id],
    );
    await one(
      'supportAccessGrant',
      `INSERT INTO support_access_grants (organization_id, requested_by_user_id, reason, requested_scope, requested_hours)
       VALUES ($1::uuid, $2::uuid, 'Sec support', ARRAY['project.read'], 1)`,
      [A.id, A.users.owner.id],
    );
    await one(
      'aiProposal',
      `INSERT INTO ai_proposals (organization_id, actor_user_id, capability, action, target_type, target_id,
         payload, payload_hash, resource_versions, expires_at)
       VALUES ($1::uuid, $2::uuid, 'planning', 'tasks.create', 'project', $3::uuid,
         '{}'::jsonb, repeat('a', 64), '[]'::jsonb, now() + interval '1 day')`,
      [A.id, A.users.owner.id, ids.project],
    );
    // Plan Assistant rows are owner-only (organization AND user): written in the owner's user context.
    const asOwner = <T>(sql: string, params: unknown[]) =>
      withSystem((tx) => tx.$queryRawUnsafe<T>(sql + ' RETURNING "id"', ...params), {
        db: w.systemDb,
        context: { orgId: A.id, userId: A.users.owner.id },
      });
    const [conv] = await asOwner<{ id: string }[]>(
      `INSERT INTO ai_conversations (organization_id, user_id, title) VALUES ($1::uuid, $2::uuid, 'Sec chat')`,
      [A.id, A.users.owner.id],
    );
    ids.aiConversation = conv!.id;
    await asOwner(
      `INSERT INTO ai_conversation_messages (organization_id, conversation_id, user_id, role, content)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'user', '{"text":"Sec"}'::jsonb)`,
      [A.id, conv!.id, A.users.owner.id],
    );
    const [action] = await asOwner<{ id: string }[]>(
      `INSERT INTO ai_pending_actions (organization_id, conversation_id, user_id, tool, args, summary, expires_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'create_task', '{}'::jsonb, 'Sec action', now() + interval '1 day')`,
      [A.id, conv!.id, A.users.owner.id],
    );
    ids.aiPendingAction = action!.id;
    // AI app rows are private to their person too: the matrix must find them closed to everybody else.
    await asOwner(
      `INSERT INTO mcp_connections (organization_id, user_id, session_id, client_name)
       VALUES ($1::uuid, $2::uuid, 'sec-session', 'Sec app')`,
      [A.id, A.users.owner.id],
    );
    await asOwner(
      `INSERT INTO mcp_action_approvals (organization_id, user_id, tool, args_hash, summary, client_name, expires_at)
       VALUES ($1::uuid, $2::uuid, 'delete_task', repeat('a', 43), 'Sec approval', 'Sec app', now() + interval '1 day')`,
      [A.id, A.users.owner.id],
    );
    await one(
      'embedding',
      `INSERT INTO embeddings (organization_id, source_type, source_id, chunk_index, title, content, content_hash,
         embedding, model)
       VALUES ($1::uuid, 'task', $2::uuid, 0, 'Sec', 'Sec', repeat('b', 64), $3::vector, 'mock-embed')`,
      [A.id, ids.task, vec],
    );
    await keyless(
      `INSERT INTO ai_index_queue (organization_id, source_type, source_id) VALUES ($1::uuid, 'task', $2::uuid)`,
      [A.id, ids.task],
    );
    await one(
      'competitor',
      `INSERT INTO competitor_profiles (organization_id, brand_id, provider, handle, display_name, created_by_membership_id)
       VALUES ($1::uuid, $2::uuid, 'mock', 'sec_rival', 'Sec rival', $3::uuid)`,
      [A.id, ids.brand, m.owner.id],
    );
    await one(
      'competitorSnapshot',
      `INSERT INTO competitor_snapshots (organization_id, competitor_id, social_account_id, collected_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, now())`,
      [A.id, ids.competitor, ids.socialAccount],
    );
    await one(
      'inboxItem',
      `INSERT INTO social_inbox_items (organization_id, social_account_id, provider, provider_event_id, kind, author, body,
         occurred_at)
       VALUES ($1::uuid, $2::uuid, 'mock', 'sec-1', 'comment', 'someone', 'Sec comment', now())`,
      [A.id, ids.socialAccount],
    );
    await keyless(
      `INSERT INTO social_inbox_pulls (organization_id, social_account_id, last_attempt_at, next_pull_at, last_status)
       VALUES ($1::uuid, $2::uuid, now(), now() + interval '1 day', 'ok')`,
      [A.id, ids.socialAccount],
    );
  });

  // ---- delivery procedure (v1.2): written directly in the shape the procedures module uses --------------------
  await step('procedure rows', async () => {
    need('project', 'phase');
    const one = async (key: string, sql: string, params: unknown[]): Promise<void> => {
      const rows = await w.inOrg(A.id, (tx) =>
        tx.$queryRawUnsafe<{ id: string }[]>(sql + ' RETURNING "id"', ...params),
      );
      ids[key] = rows[0]!.id;
    };
    await one(
      'procedureTemplate',
      `INSERT INTO procedure_templates (organization_id, code, name, name_ar, built_in)
       VALUES ($1::uuid, 'SEC', 'Sec procedure', 'Sec', false)`,
      [A.id],
    );
    await one(
      'procedureVersion',
      `INSERT INTO procedure_template_versions (organization_id, template_id, version, definition)
       VALUES ($1::uuid, $2::uuid, 1, '{}'::jsonb)`,
      [A.id, ids.procedureTemplate],
    );
    await one(
      'orgRoleDefault',
      `INSERT INTO org_role_defaults (organization_id, role, membership_id) VALUES ($1::uuid, 'qa', $2::uuid)`,
      [A.id, m.owner.id],
    );
    await one(
      'projectRole',
      `INSERT INTO project_roles (organization_id, project_id, role, membership_id)
       VALUES ($1::uuid, $2::uuid, 'qa', $3::uuid)`,
      [A.id, ids.project, m.owner.id],
    );
    await one(
      'projectStage',
      `INSERT INTO project_stages (organization_id, project_id, phase_id, code, kind, name, name_ar, position, weight,
         owner_role, status)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'S1', 'stage', 'Sec stage', 'Sec', 0, 5, 'qa', 'open')`,
      [A.id, ids.project, ids.phase],
    );
    await one(
      'stageCriterion',
      `INSERT INTO stage_criteria (organization_id, stage_id, key, text, text_ar)
       VALUES ($1::uuid, $2::uuid, 'sec', 'Sec', 'Sec')`,
      [A.id, ids.projectStage],
    );
    await one(
      'stageOutput',
      `INSERT INTO stage_outputs (organization_id, stage_id, key, name, name_ar)
       VALUES ($1::uuid, $2::uuid, 'sec', 'Sec', 'Sec')`,
      [A.id, ids.projectStage],
    );
    await one(
      'tailoringLog',
      `INSERT INTO tailoring_logs (organization_id, project_id, action, payload, reason, actor_membership_id)
       VALUES ($1::uuid, $2::uuid, 'merge', '{}'::jsonb, 'Sec', $3::uuid)`,
      [A.id, ids.project, m.owner.id],
    );
    await one(
      'templateRecommendation',
      `INSERT INTO template_recommendations (organization_id, brief, brief_hash, ranking, no_strong_fit, source,
         actor_membership_id)
       VALUES ($1::uuid, 'Sec brief', repeat('c', 64), '[]'::jsonb, true, 'rules', $2::uuid)`,
      [A.id, m.owner.id],
    );
    await one(
      'projectEnvironment',
      `INSERT INTO project_environments (organization_id, project_id, kind, label, url)
       VALUES ($1::uuid, $2::uuid, 'staging', 'Sec', 'https://sec.example.test')`,
      [A.id, ids.project],
    );
    await one(
      'projectProfileItem',
      `INSERT INTO project_profile_items (organization_id, project_id, section, title, url, created_by_membership_id)
       VALUES ($1::uuid, $2::uuid, 'logic', 'Sec', 'https://sec.example.test', $3::uuid)`,
      [A.id, ids.project, m.owner.id],
    );
    await one(
      'contentPlanImport',
      `INSERT INTO content_plan_imports (organization_id, created_by_membership_id, file_name, header_signature)
       VALUES ($1::uuid, $2::uuid, 'sec.csv', 'date')`,
      [A.id, m.owner.id],
    );
    await one(
      'contentPlanPost',
      `INSERT INTO content_plan_posts (organization_id, project_id, planned_date, heading, created_by_membership_id)
       VALUES ($1::uuid, $2::uuid, '2026-12-28', 'Sec', $3::uuid)`,
      [A.id, ids.project, m.owner.id],
    );
    await one(
      'contentPlanChannel',
      `INSERT INTO content_plan_channels (organization_id, post_id, channel)
       VALUES ($1::uuid, $2::uuid, 'instagram')`,
      [A.id, ids.contentPlanPost],
    );
    await one(
      'contentPlanIdea',
      `INSERT INTO content_plan_ideas (organization_id, project_id, title, created_by_membership_id)
       VALUES ($1::uuid, $2::uuid, 'Sec', $3::uuid)`,
      [A.id, ids.project, m.owner.id],
    );
    await one(
      'contentPlanImportRow',
      `INSERT INTO content_plan_import_rows (organization_id, import_id, row_no, data)
       VALUES ($1::uuid, $2::uuid, 1, '{}'::jsonb)`,
      [A.id, ids.contentPlanImport],
    );
    await one(
      'oneOsConnection',
      `INSERT INTO one_os_connections (organization_id, key_ciphertext, key_hint, workspace_id, workspace_name,
         connected_by_membership_id)
       VALUES ($1::uuid, 'v1.k1.a.b.c', 'hint', 'ws', 'Sec', $2::uuid)`,
      [A.id, m.owner.id],
    );
    await one(
      'environmentCredential',
      `INSERT INTO environment_credentials (organization_id, environment_id, label, secret_ciphertext,
         secret_key_version, created_by_membership_id)
       VALUES ($1::uuid, $2::uuid, 'Sec', 'v1.k1.a.b.c', 'k1', $3::uuid)`,
      [A.id, ids.projectEnvironment, m.owner.id],
    );
  });

  // ---- automation -----------------------------------------------------------------------------------------
  await step('automation', async () => {
    const wf = ok(
      await owner.post(v1('automation/workflows'), { name: 'Sec workflow' }),
      'workflow',
    );
    ids.workflow = wf.id;
    ids.hook = ok(await owner.post(v1('automation/hooks'), { name: 'Sec hook' }), 'hook').hook?.id;
    ok(
      await owner.post(v1('automation/destinations'), {
        name: 'Sec destination',
        url: 'https://example.com/hook',
      }),
      'destination',
    );
    // A published version and a finished run: written the way the engine writes them.
    await w.inOrg(A.id, async (tx) => {
      const v = await tx.workflowVersion.create({
        data: {
          organizationId: A.id,
          workflowId: wf.id,
          version: 1,
          definition: {},
          publishedByMembershipId: m.owner.id,
        },
      });
      await tx.workflowRun.create({
        data: {
          organizationId: A.id,
          workflowId: wf.id,
          workflowVersionId: v.id,
          runAsMembershipId: m.owner.id,
          status: 'failed',
          triggerType: 'event',
          triggerKey: `sec-${randomUUID()}`,
          finishedAt: new Date(),
          errorCode: 'SEC_PROBE',
        },
      });
    });
  });

  await step('mcp tokens', async () => {
    ok(
      await owner.post(v1('mcp-tokens'), {
        name: 'Sec token',
        scopes: ['read'],
        expiresInDays: 30,
      }),
      'mcp token',
    );
  });

  // ---- reports, AI, notifications ------------------------------------------------------------------------
  await step('reports', async () => {
    ok(
      await owner.post(v1('reports/exports'), {
        type: 'budget_variance',
        from: '2026-01-01',
        to: '2026-12-31',
      }),
      'export',
    );
    ok(
      await owner.post(v1('reports/schedules'), {
        name: 'Sec schedule',
        type: 'projects_overview',
        window: 'last_7_days',
        cadence: 'daily',
        hour: 8,
        recipientMembershipIds: [m.executive.id],
      }),
      'report schedule',
    );
  });
  await step('ai policy', async () => {
    ok(
      await owner.put(v1('ai/policy'), {
        allowedProviders: ['mock'],
        allowedModels: ['mock-1'],
        externalProvidersAllowed: false,
        defaultProvider: null,
        defaultModel: null,
        monthlyTokenBudget: null,
        monthlyCostBudgetMicros: null,
        retentionDays: 30,
        redaction: { emails: true, phones: true, tokens: true, customPatterns: [] },
      }),
      'ai policy',
    );
  });
  await step('notification + preference', async () => {
    ok(
      await owner.put(v1('notifications/preferences'), {
        category: 'task',
        channel: 'email',
        enabled: false,
      }),
      'preference',
    );
    // Notifications are written by the worker only (plan_app has no INSERT).
    for (const userId of [A.users.owner.id, w.bare.user.id])
      await asWorker(
        w,
        A.id,
        `INSERT INTO notifications (organization_id, recipient_user_id, event_type, category, dedup_key, title)
         VALUES ($1::uuid, $2::uuid, 'task.assigned', 'task', $3, '{"en":"Probe","ar":"Probe"}'::jsonb)`,
        [A.id, userId, `sec-${randomUUID()}`],
        userId,
      );
  });

  return { failures, ids };
}

/** Org A's first row (oldest) of every tenant table with an `id`, as the superuser sees it. */
export async function fixtureIds(w: World, orgId: string, tableNames: readonly string[]) {
  const out = new Map<string, string>();
  for (const t of tableNames) {
    const col = t === 'organizations' ? 'id' : 'organization_id';
    const rows = await suQuery<{ id: string }>(
      w,
      `SELECT id::text AS id FROM "${t}" WHERE "${col}" = $1 ORDER BY ctid LIMIT 1`,
      [orgId],
    );
    if (rows[0]) out.set(t, rows[0].id);
  }
  return out;
}

/** Every id of every row of `orgId`, plus its members' user ids: what must never appear in another tenant's answer. */
export async function tenantIdSet(w: World, orgId: string, tableNames: readonly string[]) {
  const out = new Set<string>([orgId]);
  for (const t of tableNames) {
    if (t === 'organizations') continue;
    for (const r of await suQuery<{ id: string }>(
      w,
      `SELECT id::text AS id FROM "${t}" WHERE organization_id = $1`,
      [orgId],
    ))
      out.add(r.id);
  }
  for (const r of await suQuery<{ id: string }>(
    w,
    `SELECT DISTINCT user_id::text AS id FROM memberships WHERE organization_id = $1
       AND user_id NOT IN (SELECT user_id FROM memberships WHERE organization_id <> $1)`,
    [orgId],
  ))
    out.add(r.id);
  return out;
}
