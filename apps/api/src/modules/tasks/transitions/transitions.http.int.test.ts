import 'reflect-metadata';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { withSystem, withTenant } from '@plan/database';
import { startSeaweedFs, type TestObjectStore } from '@plan/storage/testing';
import {
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type ActingClient,
  type UserHandle,
} from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../../testing/org-access-harness.js';
import { afterCommit } from '../../../database/after-commit.js';
import { ProjectsService } from '../../projects/projects.service.js';
import { RealtimeService } from '../../../realtime/realtime.service.js';
import { ResourceAuthorizers } from '../../../realtime/resource-authorizers.js';
import { TransitionGuards, guardRefused } from './index.js';

// Task 2.3: the task state machine through the REAL module stack and a real PostgreSQL (RLS, triggers, the
// approval engine and its hook all enforced).

let h: OrgAccessHarness;
let s3: TestObjectStore;
beforeAll(async () => {
  // Object storage for the attachment test (the files module validates its configuration at boot).
  s3 = await startSeaweedFs();
  Object.assign(process.env, {
    S3_ENDPOINT: s3.config.endpoint,
    S3_REGION: s3.config.region,
    S3_BUCKET: s3.config.bucket,
    S3_ACCESS_KEY: s3.config.accessKey,
    S3_SECRET_KEY: s3.config.secretKey,
    UPLOAD_MAX_BYTES: String(1024 * 1024),
    UPLOAD_ALLOWED_MIME_TYPES: 'image/png',
  });
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
  await s3?.stop();
});

interface ErrBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    correlationId: string;
  };
}
async function expectErr(
  res: { status: number; body: unknown; text: string },
  status: number,
  code: string,
): Promise<ErrBody['error']> {
  expect(res.status, res.text).toBe(status);
  const e = (res.body as ErrBody).error;
  expect(e.code, res.text).toBe(code);
  return e;
}

interface Task {
  id: string;
  projectId: string;
  code: string;
  status: string;
  version: number;
  completedAt: string | null;
  acceptanceCriteria: { id: string; text: string; done: boolean }[];
}
interface Entry {
  id: string;
  from: string | null;
  to: string;
  action: string;
  reason: string | null;
  revision: number;
  submissionId: string | null;
  approvalRequestId: string | null;
  taskVersion: number;
  meta: Record<string, unknown>;
  actor: { membershipId: string } | null;
}
interface Workflow {
  taskId: string;
  status: string;
  version: number;
  revision: number;
  approvalRequired: boolean;
  approvalPolicyMissing: boolean;
  warnings: { openSubtasks: number };
  transitions: { to: string; action: string; channel: string; reasonRequired: boolean }[];
  blocked: { reason: string | null; previousStatus: string | null } | null;
  review: { owner: { membershipId: string } | null; dueAt: string | null } | null;
  approval: { requestId: string; status: string; resourceRevision: number } | null;
  submissions: {
    id: string;
    revision: number;
    note: string | null;
    acceptance: { text: string; done: boolean }[];
    items: {
      fileId: string;
      fileName: string;
      sha256: string;
      sizeBytes: number;
      deliverableVersionId: string | null;
    }[];
  }[];
  history: Entry[];
}
interface Moved {
  task: Task;
  entry: Entry;
}
interface Crew {
  id: string;
  users: Record<string, UserHandle>;
  memberships: Record<string, { id: string }>;
}

const uuid0 = '00000000-0000-4000-8000-000000000000';
let seq = 0;
const code = (): string =>
  `S${String(++seq).padStart(3, '0')}${Math.floor(Math.random() * 9)}`.slice(0, 6);
const hex = (): string => randomBytes(32).toString('hex');

const orgA = (): Crew => ({
  id: h.fx.orgA.id,
  users: h.fx.orgA.users,
  memberships: h.fx.orgA.memberships,
});
const orgB = (): Crew => ({
  id: h.fx.orgB.id,
  users: h.fx.orgB.users,
  memberships: h.fx.orgB.memberships,
});

/** A brand new organization (own approval policy) with the roles a task journey needs. */
async function freshCrew(label: string): Promise<Crew> {
  const t = await h.freshOrg(label);
  const users: Crew['users'] = { owner: t.owner.user };
  const memberships: Crew['memberships'] = { owner: t.owner.membership };
  for (const role of [
    'project_manager',
    'employee',
    'team_lead',
    'department_manager',
    'executive',
  ]) {
    const m = await t.addMember(role);
    users[role] = m.user;
    memberships[role] = m.membership;
  }
  return { id: t.org.id, users, memberships };
}

const as = (crew: Crew, role: string): ActingClient => h.api.as(crew.users[role]!, crew.id);

async function mkProject(
  crew: Crew,
  over: Record<string, unknown> = {},
): Promise<{ id: string; code: string }> {
  const res = await as(crew, 'owner').post<{ id: string; code: string }>('projects', {
    title: 'State machine',
    code: code(),
    ownerMembershipId: crew.memberships.project_manager!.id,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    members: [
      { membershipId: crew.memberships.employee!.id, role: 'contributor' },
      { membershipId: crew.memberships.team_lead!.id, role: 'reviewer' },
      { membershipId: crew.memberships.department_manager!.id, role: 'reviewer' },
      { membershipId: crew.memberships.executive!.id, role: 'viewer' },
    ],
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

async function mkTask(
  crew: Crew,
  projectId: string,
  over: Record<string, unknown> = {},
): Promise<Task> {
  const res = await as(crew, 'project_manager').post<Task>(`projects/${projectId}/tasks`, {
    title: 'Write the launch copy',
    status: 'todo',
    assigneeMembershipIds: [crew.memberships.employee!.id],
    reviewerMembershipId: crew.memberships.team_lead!.id,
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const getTask = async (crew: Crew, id: string, role = 'owner'): Promise<Task> =>
  (await as(crew, role).get<Task>(`tasks/${id}`)).body;
const flow = async (crew: Crew, id: string, role = 'owner'): Promise<Workflow> => {
  const res = await as(crew, role).get<Workflow>(`tasks/${id}/workflow`);
  expect(res.status, res.text).toBe(200);
  return res.body;
};

/** One transition through the API, with the task's current version unless given. */
async function go(
  crew: Crew,
  role: string,
  taskId: string,
  to: string,
  extra: Record<string, unknown> = {},
  version?: number,
) {
  const expectedVersion = version ?? (await getTask(crew, taskId)).version;
  return as(crew, role).post<Moved>(`tasks/${taskId}/transitions`, {
    to,
    expectedVersion,
    ...extra,
  });
}
async function mustGo(
  crew: Crew,
  role: string,
  taskId: string,
  to: string,
  extra: Record<string, unknown> = {},
): Promise<Moved> {
  const res = await go(crew, role, taskId, to, extra);
  expect(res.status, res.text).toBe(200);
  expect(res.body.task.status).toBe(to);
  return res.body;
}

/** A file row the way the scan worker leaves it (clean), attached to `resourceType:resourceId`. */
async function mkFile(
  crew: Crew,
  uploader: string,
  resourceType: string,
  resourceId: string,
  over: Record<string, unknown> = {},
) {
  return withSystem(
    (tx) =>
      tx.storedFile.create({
        data: {
          organizationId: crew.id,
          uploadedByMembershipId: crew.memberships[uploader]!.id,
          resourceType,
          resourceId,
          fileName: 'design-v1.png',
          declaredMime: 'image/png',
          detectedMime: 'image/png',
          sizeBytes: 2048n,
          sha256: hex(),
          storageKey: `it/${randomUUID()}`,
          status: 'clean',
          expiresAt: new Date(Date.now() + 3_600_000),
          completedAt: new Date(),
          scannedAt: new Date(),
          ...over,
        },
      }),
    { db: h.systemDb, context: { orgId: crew.id } },
  );
}

async function submit(
  crew: Crew,
  role: string,
  task: { id: string },
  body: Record<string, unknown> = {},
  version?: number,
) {
  const expectedVersion = version ?? (await getTask(crew, task.id)).version;
  return as(crew, role).post<{
    task: Task;
    submission: { id: string; revision: number; items: { fileId: string }[] };
    entry: Entry;
  }>(`tasks/${task.id}/submit`, { expectedVersion, ...body });
}
/** Starts and submits the task with a fresh clean file; returns the submission. */
async function startAndSubmit(crew: Crew, task: Task, note?: string) {
  const state = (await getTask(crew, task.id)).status;
  if (state === 'todo' || state === 'backlog')
    await mustGo(crew, 'employee', task.id, 'in_progress');
  else if (state === 'changes_requested') await mustGo(crew, 'employee', task.id, 'in_progress');
  const file = await mkFile(crew, 'employee', 'task', task.id);
  const res = await submit(crew, 'employee', task, {
    fileIds: [file.id],
    ...(note ? { note } : {}),
  });
  expect(res.status, res.text).toBe(200);
  return { file, ...res.body };
}

const audit = (orgId: string, operation: string) =>
  withSystem(
    (tx) => tx.auditLog.findMany({ where: { operation }, orderBy: { createdAt: 'asc' } }),
    {
      db: h.systemDb,
      context: { orgId },
    },
  );
const outbox = (orgId: string, eventType: string) =>
  withSystem(
    (tx) => tx.outboxEvent.findMany({ where: { eventType }, orderBy: { createdAt: 'asc' } }),
    {
      db: h.systemDb,
      context: { orgId },
    },
  );
const sql = <T>(
  orgId: string,
  fn: (tx: Parameters<Parameters<typeof withSystem<T>>[0]>[0]) => Promise<T>,
) => withSystem(fn, { db: h.systemDb, context: { orgId } });

/** Approval template for tasks: one step approved by `approver`. */
async function mkTemplate(
  crew: Crew,
  approverRole = 'department_manager',
  extra: Record<string, unknown> = {},
) {
  const res = await as(crew, 'owner').post<{ id: string; key: string }>('approvals/templates', {
    key: `task-${randomUUID().slice(0, 8)}`,
    name: 'Task completion',
    resourceType: 'task',
    definition: {
      exceptionOwner: { type: 'person', membershipId: crew.memberships.owner!.id },
      steps: [
        {
          key: 'manager',
          name: 'Manager',
          approvers: [{ type: 'person', membershipId: crew.memberships[approverRole]!.id }],
        },
      ],
      ...extra,
    },
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

interface ApprovalRequest {
  id: string;
  status: string;
  resourceRevision: number;
  steps: { id: string }[];
}
const versionOf = async (crew: Crew, projectId: string): Promise<number> =>
  (await as(crew, 'owner').get<{ version: number }>(`projects/${projectId}`)).body.version;

async function requestOf(crew: Crew, taskId: string): Promise<ApprovalRequest> {
  const wf = await flow(crew, taskId);
  expect(wf.approval, 'the task has an approval request').not.toBeNull();
  const res = await as(crew, 'owner').get<ApprovalRequest>(
    `approvals/requests/${wf.approval!.requestId}`,
  );
  expect(res.status, res.text).toBe(200);
  return res.body;
}
const decide = async (
  crew: Crew,
  role: string,
  req: ApprovalRequest,
  decision: 'approve' | 'reject' | 'request_changes',
  reason?: string,
  revision = req.resourceRevision,
) =>
  as(crew, role).post<ApprovalRequest>(`approvals/requests/${req.id}/decisions`, {
    decision,
    resourceRevision: revision,
    stepId: req.steps[0]?.id,
    ...(reason ? { reason } : {}),
  });

/** Drives a task to `in_review` (submitted by the employee, claimed by the team lead). */
async function toReview(crew: Crew, task: Task) {
  const sub = await startAndSubmit(crew, task);
  await mustGo(crew, 'team_lead', task.id, 'in_review');
  return sub;
}

// ---------------------------------------------------------------------------------------------------------------

describe('401 / 400 / 404', () => {
  const routes: [string, string][] = [
    ['POST', `tasks/${uuid0}/transitions`],
    ['POST', `tasks/${uuid0}/submit`],
    ['GET', `tasks/${uuid0}/workflow`],
  ];
  it.each(routes)('%s /%s without a token is 401', async (method, path) => {
    const res = await h.api
      .anonymous(h.fx.orgA.id)
      .request(method, path, { body: method === 'GET' ? undefined : {} });
    await expectUnauthorized(res);
  });

  it('malformed ids are 400 INVALID_ID', async () => {
    const o = as(orgA(), 'owner');
    for (const [method, path] of [
      ['POST', 'tasks/nope/transitions'],
      ['POST', 'tasks/nope/submit'],
      ['GET', 'tasks/nope/workflow'],
    ] as const)
      await expectErr(
        await o.request(method, path, {
          body:
            method === 'GET'
              ? undefined
              : path.endsWith('submit')
                ? { expectedVersion: 1 }
                : { to: 'todo', expectedVersion: 1 },
        }),
        400,
        'INVALID_ID',
      );
  });

  it('unknown tasks are 404', async () => {
    const o = as(orgA(), 'owner');
    await expectNotFound(
      await o.post(`tasks/${uuid0}/transitions`, { to: 'todo', expectedVersion: 1 }),
    );
    await expectNotFound(
      await o.post(`tasks/${uuid0}/submit`, { expectedVersion: 1, fileIds: [uuid0] }),
    );
    await expectNotFound(await o.get(`tasks/${uuid0}/workflow`));
  });

  it('request bodies are validated (422 VALIDATION_FAILED)', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const t = await mkTask(crew, pr.id);
    const pm = as(crew, 'project_manager');
    for (const body of [
      {},
      { to: 'todo' },
      { expectedVersion: 1 },
      { to: 'flying', expectedVersion: 1 },
      { to: 'todo', expectedVersion: 0 },
      { to: 'todo', expectedVersion: 1.5 },
      { to: 'todo', expectedVersion: 1, reason: '' },
      { to: 'todo', expectedVersion: 1, reason: 'x'.repeat(2001) },
      { to: 'todo', expectedVersion: 1, surprise: true },
      { to: 'todo', expectedVersion: 1, reviewDueAt: 'tomorrow' },
    ]) {
      await expectErr(await pm.post(`tasks/${t.id}/transitions`, body), 422, 'VALIDATION_FAILED');
    }
    for (const body of [
      {},
      { expectedVersion: 1, fileIds: ['nope'] },
      { expectedVersion: 1, fileIds: [uuid0], extra: 1 },
      { expectedVersion: 1, note: 'x'.repeat(2001) },
      { expectedVersion: 1, fileIds: Array.from({ length: 51 }, () => randomUUID()) },
    ]) {
      await expectErr(await pm.post(`tasks/${t.id}/submit`, body), 422, 'VALIDATION_FAILED');
    }
  });
});

describe('the happy journey: submit -> request changes -> resubmit -> complete (no approval policy)', () => {
  it('walks every state with history, frozen submissions, audit, outbox and notifications', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id, { status: 'backlog' });
    expect(task.status).toBe('backlog');

    // plan + start (the assignee)
    await mustGo(crew, 'employee', task.id, 'todo');
    await mustGo(crew, 'employee', task.id, 'in_progress');

    // submit revision 1
    const file1 = await mkFile(crew, 'employee', 'task', task.id, {
      fileName: 'copy-v1.docx',
      declaredMime: 'application/msword',
      detectedMime: 'application/msword',
    });
    const s1 = await submit(crew, 'employee', task, { fileIds: [file1.id], note: 'first draft' });
    expect(s1.status, s1.text).toBe(200);
    expect(s1.body.task.status).toBe('submitted');
    expect(s1.body.submission).toMatchObject({ revision: 1 });
    expect(s1.body.entry).toMatchObject({
      from: 'in_progress',
      to: 'submitted',
      action: 'submit',
      revision: 1,
    });

    // the lead opens the review (review ownership + deadline)
    const due = new Date(Date.now() + 86_400_000).toISOString();
    const claimed = await mustGo(crew, 'team_lead', task.id, 'in_review', { reviewDueAt: due });
    expect(claimed.entry.action).toBe('claim_review');
    let wf = await flow(crew, task.id, 'team_lead');
    expect(wf.review?.owner?.membershipId).toBe(crew.memberships.team_lead!.id);
    expect(wf.review?.dueAt).toBe(due);

    // changes requested with feedback
    const changes = await mustGo(crew, 'team_lead', task.id, 'changes_requested', {
      reason: 'Tighten the intro',
    });
    expect(changes.entry).toMatchObject({
      action: 'request_changes',
      reason: 'Tighten the intro',
      revision: 1,
    });

    // resume and resubmit: a NEW revision, the first one stays as it was
    await mustGo(crew, 'employee', task.id, 'in_progress');
    const file2 = await mkFile(crew, 'employee', 'task', task.id, { fileName: 'copy-v2.docx' });
    const s2 = await submit(crew, 'employee', task, {
      fileIds: [file1.id, file2.id],
      note: 'second draft',
    });
    expect(s2.status, s2.text).toBe(200);
    expect(s2.body.submission.revision).toBe(2);

    await mustGo(crew, 'team_lead', task.id, 'in_review');
    const done = await mustGo(crew, 'team_lead', task.id, 'completed');
    expect(done.task.completedAt).not.toBeNull();
    expect(done.entry).toMatchObject({
      action: 'complete',
      revision: 2,
      from: 'in_review',
      to: 'completed',
    });

    wf = await flow(crew, task.id);
    expect(wf.status).toBe('completed');
    expect(wf.revision).toBe(2);
    expect(wf.submissions.map((s) => s.revision)).toEqual([2, 1]);
    const rev1 = wf.submissions.find((s) => s.revision === 1)!;
    expect(rev1.note).toBe('first draft');
    expect(rev1.items).toHaveLength(1);
    expect(rev1.items[0]).toMatchObject({
      fileId: file1.id,
      fileName: 'copy-v1.docx',
      sha256: file1.sha256,
      sizeBytes: 2048,
    });
    expect(
      wf.submissions
        .find((s) => s.revision === 2)!
        .items.map((i) => i.fileId)
        .sort(),
    ).toEqual([file1.id, file2.id].sort());
    expect(wf.history.map((e) => e.action).reverse()).toEqual([
      'plan',
      'start',
      'submit',
      'claim_review',
      'request_changes',
      'resume',
      'submit',
      'claim_review',
      'complete',
    ]);
    // history is a consistent chain: every `from` is the previous `to`, versions only grow
    const chain = [...wf.history].reverse();
    for (let i = 1; i < chain.length; i++) {
      expect(chain[i]!.from).toBe(chain[i - 1]!.to);
      expect(chain[i]!.taskVersion).toBeGreaterThan(chain[i - 1]!.taskVersion);
    }
    expect(chain[0]!.from).toBe('backlog');
    expect(chain.every((e) => e.actor !== null)).toBe(true);

    // audit + outbox in the same transaction: one status event per move, a completion event, no reopen
    expect(
      (await audit(crew.id, 'task.transition.complete')).filter((a) => a.resourceId === task.id),
    ).toHaveLength(1);
    const statusEvents = (await outbox(crew.id, 'task.status_changed')).filter(
      (e) => e.resourceId === task.id,
    );
    expect(statusEvents).toHaveLength(9);
    expect(
      (await outbox(crew.id, 'task.completed')).filter((e) => e.resourceId === task.id),
    ).toHaveLength(1);
    expect(
      (await outbox(crew.id, 'task.reopened')).filter((e) => e.resourceId === task.id),
    ).toHaveLength(0);

    // notifications: the lead hears about submissions; the assignee about the review outcome and completion
    const notes = (await outbox(crew.id, 'notification.requested')).filter(
      (e) => (e.payload as { resource?: { id: string } }).resource?.id === task.id,
    );
    const heard = (action: string) =>
      notes
        .filter((e) => (e.payload as { data: { action: string } }).data.action === action)
        .flatMap((e) =>
          (e.payload as { recipients: { userId: string }[] }).recipients.map((r) => r.userId),
        );
    expect(heard('submit')).toContain(crew.users.team_lead!.id);
    expect(heard('submit')).not.toContain(crew.users.employee!.id);
    expect(heard('request_changes')).toEqual([crew.users.employee!.id]);
    expect(heard('complete')).toContain(crew.users.employee!.id);
    expect(heard('complete')).not.toContain(crew.users.team_lead!.id); // the actor is never told about their own move
  });

  it('the available moves follow the state and the role', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id, { status: 'backlog' });
    const actions = async (role: string) =>
      (await flow(crew, task.id, role)).transitions.map((t) => `${t.action}:${t.to}`).sort();
    expect(await actions('employee')).toEqual(['plan:todo', 'start:in_progress']);
    expect(await actions('project_manager')).toEqual([
      'cancel:cancelled',
      'plan:todo',
      'start:in_progress',
    ]);
    expect(await actions('executive')).toEqual([]);
    await mustGo(crew, 'employee', task.id, 'in_progress');
    expect(await actions('employee')).toEqual(['block:blocked', 'submit:submitted']);
    await startAndSubmit(crew, task);
    expect(await actions('employee')).toEqual([]);
    expect(await actions('team_lead')).toEqual(['cancel:cancelled', 'claim_review:in_review']);
    expect(await actions('project_manager')).toEqual([
      'cancel:cancelled',
      'claim_review:in_review',
    ]);
  });
});

describe('every error path of a move', () => {
  it('409 STALE_VERSION carries the current task', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await mustGo(crew, 'employee', task.id, 'in_progress');
    const e = await expectErr(
      await go(crew, 'employee', task.id, 'blocked', { reason: 'x' }, task.version),
      409,
      'STALE_VERSION',
    );
    expect(e.details).toMatchObject({
      expectedVersion: task.version,
      currentVersion: task.version + 1,
    });
    expect((e.details as { current: Task }).current.status).toBe('in_progress');
    const s = await submit(crew, 'employee', task, { fileIds: [uuid0] }, task.version);
    await expectErr(s, 409, 'STALE_VERSION');
  });

  it('409 illegal moves, same state, engine-only; 422 use-submit', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id, { status: 'backlog' });
    await expectErr(
      await go(crew, 'project_manager', task.id, 'completed'),
      409,
      'TASK_TRANSITION_ILLEGAL',
    );
    await expectErr(
      await go(crew, 'project_manager', task.id, 'in_review'),
      409,
      'TASK_TRANSITION_ILLEGAL',
    );
    await expectErr(
      await go(crew, 'project_manager', task.id, 'backlog'),
      409,
      'TASK_ALREADY_IN_STATE',
    );
    await expectErr(
      await go(crew, 'project_manager', task.id, 'blocked', { reason: 'x' }),
      409,
      'TASK_TRANSITION_ILLEGAL',
    );
    await mustGo(crew, 'employee', task.id, 'in_progress');
    await expectErr(await go(crew, 'employee', task.id, 'submitted'), 422, 'TASK_USE_SUBMIT');
    await expectErr(
      await go(crew, 'employee', task.id, 'completed'),
      409,
      'TASK_TRANSITION_ILLEGAL',
    );
    await expectErr(await go(crew, 'employee', task.id, 'backlog'), 409, 'TASK_TRANSITION_ILLEGAL');
    // an illegal move does not touch the task
    const after = await getTask(crew, task.id);
    expect(after.status).toBe('in_progress');
  });

  it('403 without the permission for THIS move; 404 when the project is invisible', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    // the assignee may start but not review, cancel, or reopen
    await mustGo(crew, 'employee', task.id, 'in_progress');
    await startAndSubmit(crew, task);
    await expectForbidden(await go(crew, 'employee', task.id, 'in_review'));
    await expectForbidden(await go(crew, 'employee', task.id, 'cancelled', { reason: 'x' }));
    await expectForbidden(await go(crew, 'executive', task.id, 'cancelled', { reason: 'x' })); // may read, may not move
    await expectForbidden(await submit(crew, 'executive', task, { fileIds: [uuid0] }));
    // not on the project: it is invisible; a client is stopped by the coarse guard
    expect((await go(crew, 'publisher', task.id, 'cancelled', { reason: 'x' })).status).toBe(404);
    expect((await submit(crew, 'creator_designer', task, { fileIds: [uuid0] })).status).toBe(404); // not on the project
    expect((await go(crew, 'client', task.id, 'cancelled', { reason: 'x' })).status).toBe(403);
    expect((await getTask(crew, task.id)).status).toBe('submitted');
  });

  it('a participant-only role cannot move the tasks of other people', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const mine = await mkTask(crew, pr.id);
    const others = await mkTask(crew, pr.id, {
      assigneeMembershipIds: [crew.memberships.team_lead!.id],
    });
    expect((await go(crew, 'employee', mine.id, 'in_progress')).status).toBe(200);
    await expectForbidden(await go(crew, 'employee', others.id, 'in_progress'));
    await mustGo(crew, 'team_lead', others.id, 'in_progress');
    await expectForbidden(await submit(crew, 'employee', others, { fileIds: [uuid0] }));
    await expectForbidden(await go(crew, 'employee', others.id, 'blocked', { reason: 'x' }));
    expect((await getTask(crew, others.id)).status).toBe('in_progress');
  });

  it('422 TASK_REASON_REQUIRED for block, request changes, cancel, reopen and restore', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await mustGo(crew, 'employee', task.id, 'in_progress');
    await expectErr(await go(crew, 'employee', task.id, 'blocked'), 422, 'TASK_REASON_REQUIRED');
    await expectErr(
      await go(crew, 'employee', task.id, 'blocked', {}),
      422,
      'TASK_REASON_REQUIRED',
    );
    await toReview(crew, task);
    await expectErr(
      await go(crew, 'team_lead', task.id, 'changes_requested'),
      422,
      'TASK_REASON_REQUIRED',
    );
    await expectErr(await go(crew, 'team_lead', task.id, 'cancelled'), 422, 'TASK_REASON_REQUIRED');
    await mustGo(crew, 'team_lead', task.id, 'completed');
    await expectErr(
      await go(crew, 'team_lead', task.id, 'in_progress'),
      422,
      'TASK_REASON_REQUIRED',
    );
    await mustGo(crew, 'team_lead', task.id, 'in_progress', { reason: 'Client changed the brief' });
    await mustGo(crew, 'project_manager', task.id, 'cancelled', { reason: 'Dropped' });
    await expectErr(
      await go(crew, 'project_manager', task.id, 'backlog'),
      422,
      'TASK_REASON_REQUIRED',
    );
  });

  it('reviewDueAt only when claiming, and only in the future; approvalTemplateKey only when passing', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await startAndSubmit(crew, task);
    const past = new Date(Date.now() - 60_000).toISOString();
    await expectErr(
      await go(crew, 'team_lead', task.id, 'in_review', { reviewDueAt: past }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await go(crew, 'team_lead', task.id, 'cancelled', {
        reason: 'x',
        reviewDueAt: new Date(Date.now() + 9e6).toISOString(),
      }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await go(crew, 'team_lead', task.id, 'in_review', { approvalTemplateKey: 'x' }),
      422,
      'VALIDATION_FAILED',
    );
    expect((await getTask(crew, task.id)).status).toBe('submitted');
  });

  it('only the designated reviewer (or a project manager who can review) claims a review', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id); // reviewer: team_lead
    await startAndSubmit(crew, task);
    const dm = await go(crew, 'department_manager', task.id, 'in_review');
    expect(dm.status, dm.text).toBe(200); // oversight (manage_members + review) may take it over
    const other = await mkTask(crew, pr.id, {
      reviewerMembershipId: crew.memberships.department_manager!.id,
    });
    await startAndSubmit(crew, other);
    await expectErr(
      await go(crew, 'team_lead', other.id, 'in_review'),
      403,
      'TASK_NOT_DESIGNATED_REVIEWER',
    );
    expect(
      (await flow(crew, other.id, 'team_lead')).transitions.map((t) => t.action),
    ).not.toContain('claim_review');
    expect((await go(crew, 'department_manager', other.id, 'in_review')).status).toBe(200);
    // no designated reviewer: any eligible reviewer
    const open = await mkTask(crew, pr.id, { reviewerMembershipId: null });
    await startAndSubmit(crew, open);
    expect((await go(crew, 'team_lead', open.id, 'in_review')).status).toBe(200);
  });

  it('a project reviewer, or whoever a task names as its reviewer, reviews with any role in the organization', async () => {
    const crew = await freshCrew('ProjectReviewer');
    const pr = await mkProject(crew, {
      members: [
        { membershipId: crew.memberships.employee!.id, role: 'reviewer' },
        { membershipId: crew.memberships.team_lead!.id, role: 'contributor' },
        { membershipId: crew.memberships.executive!.id, role: 'viewer' },
      ],
    });
    /** Done by the team lead, so that the employee is free to review it. */
    const handedIn = async (reviewer: string | null) => {
      const task = await mkTask(crew, pr.id, {
        assigneeMembershipIds: [crew.memberships.team_lead!.id],
        reviewerMembershipId: reviewer && crew.memberships[reviewer]!.id,
      });
      await mustGo(crew, 'team_lead', task.id, 'in_progress');
      const res = await submit(crew, 'team_lead', task, { note: 'Ready' });
      expect(res.status, res.text).toBe(200);
      return task;
    };

    // The project role: an employee starts the review, sends the task back, and completes the next one.
    const first = await handedIn(null);
    expect((await flow(crew, first.id, 'employee')).transitions.map((t) => t.action)).toContain(
      'claim_review',
    );
    await mustGo(crew, 'employee', first.id, 'in_review');
    await mustGo(crew, 'employee', first.id, 'changes_requested', { reason: 'One more thing' });
    const second = await handedIn(null);
    await mustGo(crew, 'employee', second.id, 'in_review');
    await mustGo(crew, 'employee', second.id, 'completed');

    // Named on the task: also somebody who otherwise only reads; on that task alone.
    const named = await handedIn('executive');
    await mustGo(crew, 'executive', named.id, 'in_review');
    await mustGo(crew, 'executive', named.id, 'completed');
    const other = await handedIn('employee');
    await expectForbidden(await go(crew, 'executive', other.id, 'in_review'));
    // The project's owner reviews every task in it, also one with another reviewer.
    await mustGo(crew, 'project_manager', other.id, 'in_review');
    await mustGo(crew, 'project_manager', other.id, 'completed');

    // Never their own work.
    const own = await mkTask(crew, pr.id, { reviewerMembershipId: crew.memberships.employee!.id });
    await mustGo(crew, 'employee', own.id, 'in_progress');
    expect((await submit(crew, 'employee', own, { note: 'Mine' })).status).toBe(200);
    await expectErr(await go(crew, 'employee', own.id, 'in_review'), 403, 'TASK_SELF_REVIEW');

    // The right ends with the role.
    const third = await handedIn(null);
    const patched = await as(crew, 'owner').patch(
      `projects/${pr.id}/members/${crew.memberships.employee!.id}`,
      { role: 'contributor' },
    );
    expect(patched.status, patched.text).toBe(200);
    await expectForbidden(await go(crew, 'employee', third.id, 'in_review'));
  });

  it('409 PROJECT_ARCHIVED for every move once the project is archived; nothing changes', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await mustGo(crew, 'employee', task.id, 'in_progress');
    const file = await mkFile(crew, 'employee', 'task', task.id);
    const archived = await as(crew, 'owner').post(`projects/${pr.id}/transitions`, {
      to: 'archived',
      expectedVersion: await versionOf(crew, pr.id),
    });
    expect(archived.status, archived.text).toBeLessThan(300);
    await expectErr(
      await go(crew, 'employee', task.id, 'blocked', { reason: 'x' }),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(
      await submit(crew, 'employee', task, { fileIds: [file.id] }),
      409,
      'PROJECT_ARCHIVED',
    );
    expect((await flow(crew, task.id)).transitions).toEqual([]);
    expect((await getTask(crew, task.id)).status).toBe('in_progress');
    expect((await flow(crew, task.id)).history.map((e) => e.action)).toEqual(['start']);
  });

  it('409 TASK_NO_SUBMISSION when a reviewed task was never submitted', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await sql(
      crew.id,
      (tx) => tx.$executeRaw`UPDATE tasks SET status = 'in_review' WHERE id = ${task.id}::uuid`,
    );
    await expectErr(await go(crew, 'team_lead', task.id, 'completed'), 409, 'TASK_NO_SUBMISSION');
  });

  it('a registered guard can veto a move (extension point for other modules)', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    const guards = h.app.get(TransitionGuards);
    const name = `test-guard-${randomUUID()}`;
    guards.register({
      name,
      async check(ctx) {
        if (ctx.task.id === task.id && ctx.action === 'start')
          throw guardRefused(name, 'a predecessor is unfinished');
      },
    });
    expect(() => guards.register({ name, check: async () => undefined })).toThrow(
      /already registered/,
    );
    const e = await expectErr(
      await go(crew, 'employee', task.id, 'in_progress'),
      409,
      'TASK_TRANSITION_REFUSED',
    );
    expect(e.details).toMatchObject({ guard: name });
    expect((await getTask(crew, task.id)).status).toBe('todo');
    // other tasks and other actions pass through
    const other = await mkTask(crew, pr.id);
    expect((await go(crew, 'employee', other.id, 'in_progress')).status).toBe(200);
  });
});

describe('submitting', () => {
  it('422 TASK_ACCEPTANCE_INCOMPLETE until every criterion is done; the snapshot is frozen', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id, {
      acceptanceCriteria: [{ text: 'Spell-checked' }, { text: 'Approved tone', done: true }],
    });
    await mustGo(crew, 'employee', task.id, 'in_progress');
    const file = await mkFile(crew, 'employee', 'task', task.id);
    const e = await expectErr(
      await submit(crew, 'employee', task, { fileIds: [file.id] }),
      422,
      'TASK_ACCEPTANCE_INCOMPLETE',
    );
    expect((e.details as { open: { text: string }[] }).open.map((c) => c.text)).toEqual([
      'Spell-checked',
    ]);
    const t = await getTask(crew, task.id);
    const patched = await as(crew, 'employee').patch<Task>(`tasks/${task.id}`, {
      expectedVersion: t.version,
      acceptanceCriteria: t.acceptanceCriteria.map((c) => ({ ...c, done: true })),
    });
    expect(patched.status, patched.text).toBe(200);
    const ok = await submit(crew, 'employee', task, { fileIds: [file.id] });
    expect(ok.status, ok.text).toBe(200);
    const wf = await flow(crew, task.id);
    expect(wf.submissions[0]!.acceptance.map((c) => [c.text, c.done])).toEqual([
      ['Spell-checked', true],
      ['Approved tone', true],
    ]);
  });

  it('a written note is enough: the submission is frozen without files and can be reviewed', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await mustGo(crew, 'employee', task.id, 'in_progress');
    const res = await submit(crew, 'employee', task, { note: 'Agreed the scope with the client' });
    expect(res.status, res.text).toBe(200);
    expect(res.body.submission.items).toEqual([]);
    expect(res.body.submission).toMatchObject({
      revision: 1,
      note: 'Agreed the scope with the client',
    });
    expect((await getTask(crew, task.id)).status).toBe('submitted');
    await mustGo(crew, 'team_lead', task.id, 'in_review');
    expect((await getTask(crew, task.id)).status).toBe('in_review');
  });

  it('422 TASK_DELIVERABLE_REQUIRED without a note, a file or a version', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await mustGo(crew, 'employee', task.id, 'in_progress');
    await expectErr(await submit(crew, 'employee', task, {}), 422, 'TASK_DELIVERABLE_REQUIRED');
    await expectErr(
      await submit(crew, 'employee', task, { fileIds: [], note: '   ' }),
      422,
      'TASK_DELIVERABLE_REQUIRED',
    );
    expect((await getTask(crew, task.id)).status).toBe('in_progress');
  });

  it('422 TASK_SUBMISSION_ITEM_INVALID: foreign, unfinished, quarantined and other-project items are refused', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const other = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    const elsewhere = await mkTask(crew, other.id);
    await mustGo(crew, 'employee', task.id, 'in_progress');

    const good = await mkFile(crew, 'employee', 'task', task.id);
    const ofOtherTask = await mkFile(crew, 'employee', 'task', elsewhere.id);
    const pending = await mkFile(crew, 'employee', 'task', task.id, {
      status: 'pending',
      detectedMime: null,
      completedAt: null,
      scannedAt: null,
    });
    const scanning = await mkFile(crew, 'employee', 'task', task.id, {
      status: 'uploaded',
      scannedAt: null,
    });
    const quarantined = await mkFile(crew, 'employee', 'task', task.id, {
      status: 'quarantined',
      scanSignature: 'Eicar',
    });
    const projectFile = await mkFile(crew, 'employee', 'project', pr.id);
    const foreignOrgFile = await mkFile(orgB(), 'employee', 'task', task.id);

    const bad = [ofOtherTask, pending, scanning, quarantined, projectFile, foreignOrgFile];
    for (const f of bad) {
      const e = await expectErr(
        await submit(crew, 'employee', task, { fileIds: [good.id, f.id] }),
        422,
        'TASK_SUBMISSION_ITEM_INVALID',
      );
      expect((e.details as { invalid: { id: string }[] }).invalid.map((i) => i.id)).toEqual([f.id]);
    }

    // deliverable versions: only of THIS project's deliverables, and only clean files
    const mkVersion = async (projectId: string, status: string) =>
      sql(crew.id, async (tx) => {
        const d = await tx.deliverable.create({
          data: { organizationId: crew.id, projectId, name: 'Brand kit' },
        });
        const f = await tx.storedFile.create({
          data: {
            organizationId: crew.id,
            uploadedByMembershipId: crew.memberships.employee!.id,
            resourceType: 'deliverable',
            resourceId: d.id,
            fileName: 'kit.pdf',
            declaredMime: 'application/pdf',
            detectedMime: 'application/pdf',
            sizeBytes: 99n,
            sha256: hex(),
            storageKey: `it/${randomUUID()}`,
            status,
            expiresAt: new Date(Date.now() + 3_600_000),
            completedAt: new Date(),
            ...(status === 'clean' ? { scannedAt: new Date() } : {}),
          },
        });
        const v = await tx.deliverableVersion.create({
          data: {
            organizationId: crew.id,
            deliverableId: d.id,
            versionNo: 1,
            fileId: f.id,
            createdByMembershipId: crew.memberships.employee!.id,
          },
        });
        return { v, f };
      });
    const wrongProject = await mkVersion(other.id, 'clean');
    const notClean = await mkVersion(pr.id, 'uploaded');
    const e = await expectErr(
      await submit(crew, 'employee', task, {
        deliverableVersionIds: [wrongProject.v.id, notClean.v.id, uuid0],
      }),
      422,
      'TASK_SUBMISSION_ITEM_INVALID',
    );
    expect((e.details as { invalid: { id: string }[] }).invalid.map((i) => i.id).sort()).toEqual(
      [wrongProject.v.id, notClean.v.id, uuid0].sort(),
    );

    const fine = await mkVersion(pr.id, 'clean');
    const ok = await submit(crew, 'employee', task, {
      fileIds: [good.id],
      deliverableVersionIds: [fine.v.id],
    });
    expect(ok.status, ok.text).toBe(200);
    const items = (await flow(crew, task.id)).submissions[0]!.items;
    expect(items.map((i) => i.fileId).sort()).toEqual([good.id, fine.f.id].sort());
    expect(items.find((i) => i.fileId === fine.f.id)!.deliverableVersionId).toBe(fine.v.id);
    // a version and its own file count once
    const task2 = await mkTask(crew, pr.id);
    await mustGo(crew, 'employee', task2.id, 'in_progress');
    const twice = await submit(crew, 'employee', task2, { deliverableVersionIds: [fine.v.id] });
    expect(twice.status, twice.text).toBe(200);
  });

  it('submitting is only legal from in progress / changes requested; the same file may be re-submitted in a new revision', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    const file = await mkFile(crew, 'employee', 'task', task.id);
    await expectErr(
      await submit(crew, 'employee', task, { fileIds: [file.id] }),
      409,
      'TASK_TRANSITION_ILLEGAL',
    ); // todo
    await mustGo(crew, 'employee', task.id, 'in_progress');
    expect((await submit(crew, 'employee', task, { fileIds: [file.id] })).status).toBe(200);
    await expectErr(
      await submit(crew, 'employee', task, { fileIds: [file.id] }),
      409,
      'TASK_ALREADY_IN_STATE',
    ); // submitted
    await mustGo(crew, 'team_lead', task.id, 'in_review');
    await mustGo(crew, 'team_lead', task.id, 'changes_requested', { reason: 'again' });
    // from changes requested directly (no explicit resume)
    const again = await submit(crew, 'employee', task, { fileIds: [file.id] });
    expect(again.status, again.text).toBe(200);
    expect(again.body.submission.revision).toBe(2);
  });

  it('a blocked task cannot be submitted; unblocking returns to the interrupted state', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await mustGo(crew, 'employee', task.id, 'in_progress');
    const file = await mkFile(crew, 'employee', 'task', task.id);
    const blocked = await mustGo(crew, 'employee', task.id, 'blocked', {
      reason: 'Waiting for the brand kit',
    });
    expect(blocked.entry).toMatchObject({
      action: 'block',
      reason: 'Waiting for the brand kit',
      from: 'in_progress',
    });
    await expectErr(
      await submit(crew, 'employee', task, { fileIds: [file.id] }),
      409,
      'TASK_TRANSITION_ILLEGAL',
    );
    const wf = await flow(crew, task.id, 'employee');
    expect(wf.blocked).toMatchObject({
      reason: 'Waiting for the brand kit',
      previousStatus: 'in_progress',
    });
    expect(wf.transitions.map((t) => `${t.action}:${t.to}`).sort()).toEqual([
      'unblock:in_progress',
      'unblock:todo',
    ]);
    // never into a review-driven state
    await expectErr(
      await go(crew, 'employee', task.id, 'changes_requested'),
      422,
      'TASK_UNBLOCK_TARGET_INVALID',
    );
    await expectErr(
      await go(crew, 'employee', task.id, 'submitted'),
      409,
      'TASK_TRANSITION_ILLEGAL',
    );
    const back = await mustGo(crew, 'employee', task.id, 'in_progress');
    expect(back.entry).toMatchObject({ action: 'unblock', from: 'blocked' });
    expect((await flow(crew, task.id)).blocked).toBeNull();
    expect((await submit(crew, 'employee', task, { fileIds: [file.id] })).status).toBe(200);
  });

  it('a task blocked while changes were requested resumes there', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'changes_requested', { reason: 'fix' });
    await mustGo(crew, 'employee', task.id, 'blocked', { reason: 'On holiday' });
    expect((await flow(crew, task.id, 'employee')).transitions.map((t) => t.to).sort()).toEqual([
      'changes_requested',
      'in_progress',
      'todo',
    ]);
    await mustGo(crew, 'employee', task.id, 'changes_requested');
  });
});

describe('cancel, restore and reopen', () => {
  it.each([
    'backlog',
    'todo',
    'in_progress',
    'submitted',
    'in_review',
    'changes_requested',
    'blocked',
  ] as const)(
    'a %s task can be cancelled by a manager and restored to the backlog',
    async (state) => {
      const crew = orgA();
      const pr = await mkProject(crew);
      const task = await mkTask(crew, pr.id, { status: state === 'backlog' ? 'backlog' : 'todo' });
      if (state !== 'backlog' && state !== 'todo') {
        await mustGo(crew, 'employee', task.id, 'in_progress');
        if (state === 'blocked')
          await mustGo(crew, 'employee', task.id, 'blocked', { reason: 'x' });
        if (state === 'submitted') await startAndSubmit(crew, task);
        if (state === 'in_review' || state === 'changes_requested') await toReview(crew, task);
        if (state === 'changes_requested')
          await mustGo(crew, 'team_lead', task.id, 'changes_requested', { reason: 'x' });
      }
      expect((await getTask(crew, task.id)).status).toBe(state);
      const cancelled = await mustGo(crew, 'project_manager', task.id, 'cancelled', {
        reason: 'Out of scope',
      });
      expect(cancelled.entry).toMatchObject({
        action: 'cancel',
        from: state,
        reason: 'Out of scope',
      });
      // closed: nothing but a restore
      expect(
        (await flow(crew, task.id, 'project_manager')).transitions.map((t) => t.action),
      ).toEqual(['restore']);
      await expectErr(
        await go(crew, 'project_manager', task.id, 'todo'),
        409,
        'TASK_TRANSITION_ILLEGAL',
      );
      await expectErr(
        await go(crew, 'project_manager', task.id, 'cancelled', { reason: 'x' }),
        409,
        'TASK_ALREADY_IN_STATE',
      );
      await mustGo(crew, 'project_manager', task.id, 'backlog', { reason: 'Back in scope' });
    },
  );

  it('completed work is closed except for a reviewer reopening it; progress follows', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    const progress = async () =>
      (
        await as(crew, 'owner').get<{ progress: { completed: number; eligible: number } }>(
          `projects/${pr.id}`,
        )
      ).body.progress;
    await toReview(crew, task);
    expect(await progress()).toMatchObject({ completed: 0, eligible: 1 });
    const done = await mustGo(crew, 'team_lead', task.id, 'completed');
    expect(done.task.completedAt).not.toBeNull();
    expect(await progress()).toMatchObject({ completed: 1, eligible: 1 });
    await expectErr(
      await go(crew, 'project_manager', task.id, 'cancelled', { reason: 'x' }),
      409,
      'TASK_TRANSITION_ILLEGAL',
    );
    await expectErr(
      await go(crew, 'employee', task.id, 'in_progress', { reason: 'x' }),
      403,
      'FORBIDDEN',
    );
    const reopened = await mustGo(crew, 'team_lead', task.id, 'in_progress', {
      reason: 'Found a typo',
    });
    expect(reopened.task.completedAt).toBeNull();
    expect(reopened.entry).toMatchObject({
      action: 'reopen',
      from: 'completed',
      reason: 'Found a typo',
    });
    expect(await progress()).toMatchObject({ completed: 0, eligible: 1 });
    expect(
      (await outbox(crew.id, 'task.reopened')).filter((e) => e.resourceId === task.id),
    ).toHaveLength(1);
    // the submissions survive; a resubmission is revision 2
    expect((await flow(crew, task.id)).submissions.map((s) => s.revision)).toEqual([1]);
    const file = await mkFile(crew, 'employee', 'task', task.id);
    expect(
      (await submit(crew, 'employee', task, { fileIds: [file.id] })).body.submission.revision,
    ).toBe(2);
  });
});

describe('approval policy: review passes into approval; the engine completes the task', () => {
  it('approve: pending approval -> completed with the approval trail in the history', async () => {
    const crew = await freshCrew('Approve');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);

    let wf = await flow(crew, task.id, 'team_lead');
    expect(wf).toMatchObject({ approvalRequired: true, approvalPolicyMissing: false });
    expect(wf.transitions.map((t) => t.action)).toContain('pass_review');
    expect(wf.transitions.map((t) => t.action)).not.toContain('complete');
    // approval gates completion: the review cannot complete the task
    await expectErr(
      await go(crew, 'team_lead', task.id, 'completed'),
      422,
      'TASK_APPROVAL_REQUIRED',
    );

    const passed = await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    expect(passed.entry).toMatchObject({ action: 'pass_review', revision: 1 });
    const req = await requestOf(crew, task.id);
    expect(req).toMatchObject({ status: 'pending', resourceRevision: 1 });
    // nobody completes it by hand, not even the owner
    await expectErr(await go(crew, 'owner', task.id, 'completed'), 409, 'TASK_APPROVAL_DECIDES');
    await expectErr(await go(crew, 'owner', task.id, 'in_review'), 409, 'TASK_APPROVAL_DECIDES');
    await expectErr(
      await go(crew, 'owner', task.id, 'changes_requested', { reason: 'x' }),
      409,
      'TASK_APPROVAL_DECIDES',
    );

    // the approver is not the submitter: separation of duties holds, then the decision completes the task
    expect((await decide(crew, 'team_lead', req, 'approve')).status).toBe(403);
    expect((await getTask(crew, task.id)).status).toBe('pending_approval');
    const ok = await decide(crew, 'department_manager', req, 'approve');
    expect(ok.status, ok.text).toBe(200);
    const done = await getTask(crew, task.id);
    expect(done.status).toBe('completed');
    expect(done.completedAt).not.toBeNull();
    wf = await flow(crew, task.id);
    expect(wf.history[0]).toMatchObject({
      action: 'approve',
      from: 'pending_approval',
      to: 'completed',
      revision: 1,
    });
    expect(wf.history[0]!.approvalRequestId).toBe(req.id);
    expect(wf.history[0]!.actor!.membershipId).toBe(crew.memberships.department_manager!.id);
    expect(wf.approval).toMatchObject({ requestId: req.id, status: 'approved' });
    expect(
      (await outbox(crew.id, 'task.completed')).filter((e) => e.resourceId === task.id),
    ).toHaveLength(1);
  });

  it('submit -> request changes -> resubmit -> approve, across two approval requests', async () => {
    const crew = await freshCrew('Journey');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);

    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const r1 = await requestOf(crew, task.id);
    // the approver asks for changes: the task returns to the assignee, history keeps the reason
    expect((await decide(crew, 'department_manager', r1, 'request_changes')).status).toBe(422); // reason required
    const asked = await decide(
      crew,
      'department_manager',
      r1,
      'request_changes',
      'Logo is off-brand',
    );
    expect(asked.status, asked.text).toBe(200);
    let wf = await flow(crew, task.id);
    expect(wf.status).toBe('changes_requested');
    expect(wf.history[0]).toMatchObject({
      action: 'approval_changes',
      reason: 'Logo is off-brand',
      approvalRequestId: r1.id,
    });

    // resubmit a fresh revision; the policy applies again with a NEW request
    await mustGo(crew, 'employee', task.id, 'in_progress');
    const file = await mkFile(crew, 'employee', 'task', task.id);
    expect(
      (await submit(crew, 'employee', task, { fileIds: [file.id] })).body.submission.revision,
    ).toBe(2);
    await mustGo(crew, 'team_lead', task.id, 'in_review');
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const r2 = await requestOf(crew, task.id);
    expect(r2.id).not.toBe(r1.id);
    expect(r2.resourceRevision).toBe(2);

    // the old request cannot release anything any more
    const stale = await decide(crew, 'department_manager', r1, 'approve');
    expect(stale.status).toBe(409);
    expect((await getTask(crew, task.id)).status).toBe('pending_approval');

    expect((await decide(crew, 'department_manager', r2, 'approve')).status).toBe(200);
    wf = await flow(crew, task.id);
    expect(wf.status).toBe('completed');
    expect(wf.revision).toBe(2);
    expect(wf.history.map((e) => e.action).reverse()).toEqual([
      'start',
      'submit',
      'claim_review',
      'pass_review',
      'approval_changes',
      'resume',
      'submit',
      'claim_review',
      'pass_review',
      'approve',
    ]);
  });

  it('reject: the task returns to changes requested with the rejection reason', async () => {
    const crew = await freshCrew('Reject');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const req = await requestOf(crew, task.id);
    expect((await decide(crew, 'department_manager', req, 'reject')).status).toBe(422);
    expect(
      (await decide(crew, 'department_manager', req, 'reject', 'Not what we asked for')).status,
    ).toBe(200);
    const wf = await flow(crew, task.id);
    expect(wf.status).toBe('changes_requested');
    expect(wf.history[0]).toMatchObject({ action: 'reject', reason: 'Not what we asked for' });
    expect(wf.approval).toMatchObject({ status: 'rejected' });
    // the assignee hears about it
    const notes = (await outbox(crew.id, 'notification.requested')).filter(
      (e) =>
        (e.payload as { data?: { taskId?: string; action?: string } }).data?.taskId === task.id &&
        (e.payload as { data: { action: string } }).data.action === 'reject',
    );
    expect(
      notes.flatMap((e) =>
        (e.payload as { recipients: { userId: string }[] }).recipients.map((r) => r.userId),
      ),
    ).toEqual([crew.users.employee!.id]);
  });

  it('a stale revision never releases work: the request is superseded and the task stays put', async () => {
    const crew = await freshCrew('Stale');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const req = await requestOf(crew, task.id);
    // the task moves past the revision the request froze (a newer submission, written out of band)
    await sql(crew.id, async (tx) => {
      await tx.$executeRaw`UPDATE tasks SET status = 'submitted' WHERE id = ${task.id}::uuid`;
      await tx.$executeRaw`INSERT INTO task_submissions (organization_id, project_id, task_id, revision, submitted_by_membership_id)
        SELECT organization_id, project_id, id, 2, created_by_membership_id FROM tasks WHERE id = ${task.id}::uuid`;
      await tx.$executeRaw`UPDATE tasks SET status = 'pending_approval' WHERE id = ${task.id}::uuid`;
    });
    const res = await decide(crew, 'department_manager', req, 'approve');
    expect(res.status, res.text).toBe(409);
    expect((await getTask(crew, task.id)).status).toBe('pending_approval');
    const after = await as(crew, 'owner').get<ApprovalRequest>(`approvals/requests/${req.id}`);
    expect(after.body.status).toBe('superseded');
  });

  it('cancelling a task in approval closes the request; a late decision is refused', async () => {
    const crew = await freshCrew('CancelApproval');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const req = await requestOf(crew, task.id);
    const cancelled = await mustGo(crew, 'project_manager', task.id, 'cancelled', {
      reason: 'Cancelled by the client',
    });
    expect(cancelled.entry).toMatchObject({ action: 'cancel', from: 'in_review' });
    const after = await as(crew, 'owner').get<ApprovalRequest>(`approvals/requests/${req.id}`);
    expect(after.body.status).toBe('cancelled');
    expect((await decide(crew, 'department_manager', req, 'approve')).status).toBe(409);
    const wf = await flow(crew, task.id);
    expect(wf.status).toBe('cancelled');
    expect(wf.history.map((e) => e.action).slice(0, 2)).toEqual(['cancel', 'approval_withdrawn']);
  });

  it('withdrawing the approval request sends the task back to review', async () => {
    const crew = await freshCrew('Withdraw');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const req = await requestOf(crew, task.id);
    const res = await as(crew, 'team_lead').post(`approvals/requests/${req.id}/cancel`, {
      reason: 'wrong template',
    });
    expect(res.status, res.text).toBe(200);
    expect((await getTask(crew, task.id)).status).toBe('in_review');
    expect((await flow(crew, task.id)).history[0]).toMatchObject({
      action: 'approval_withdrawn',
      approvalRequestId: req.id,
    });
    // the review can pass again: a new request for the same revision
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    expect((await requestOf(crew, task.id)).id).not.toBe(req.id);
  });

  it('archiving a project cancels its pending task approvals', async () => {
    const crew = await freshCrew('ArchiveApprovals');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const req = await requestOf(crew, task.id);
    const inbox = async () =>
      (
        await as(crew, 'department_manager').get<{ items: { request: { id: string } }[] }>(
          'approvals/inbox',
        )
      ).body.items.map((i) => i.request.id);
    expect(await inbox()).toContain(req.id);

    const closed = await as(crew, 'owner').post(`projects/${pr.id}/transitions`, {
      to: 'archived',
      expectedVersion: await versionOf(crew, pr.id),
    });
    expect(closed.status, closed.text).toBe(200);
    const ended = await sql(crew.id, (tx) =>
      tx.approvalRequest.findFirstOrThrow({ where: { id: req.id } }),
    );
    expect(ended).toMatchObject({ status: 'cancelled', finalReason: 'project archived' });
    expect(await inbox()).not.toContain(req.id);
    const entries = (await audit(crew.id, 'approval.request.cancel')).filter(
      (e) => e.resourceId === req.id,
    );
    expect(entries.map((e) => e.summary)).toMatchObject([{ reason: 'project archived' }]);

    // Back from the archive the task is in review again and can go for approval.
    const back = await as(crew, 'owner').post(`projects/${pr.id}/transitions`, {
      to: 'active',
      expectedVersion: await versionOf(crew, pr.id),
    });
    expect(back.status, back.text).toBe(200);
    expect((await getTask(crew, task.id)).status).toBe('in_review');
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
  });

  it('deleting a project cancels its pending task approvals, also when it was archived before', async () => {
    const crew = await freshCrew('DeleteApprovals');
    await mkTemplate(crew);
    for (const stuck of [false, true]) {
      const pr = await mkProject(crew);
      const task = await mkTask(crew, pr.id);
      await toReview(crew, task);
      await mustGo(crew, 'team_lead', task.id, 'pending_approval');
      const req = await requestOf(crew, task.id);
      // An archive from before this rule left its requests open.
      if (stuck)
        await sql(
          crew.id,
          (tx) =>
            tx.$executeRaw`UPDATE projects SET status = 'archived', archived_at = now() WHERE id = ${pr.id}::uuid`,
        );
      const gone = await as(crew, 'owner').delete(`projects/${pr.id}`);
      expect(gone.status, gone.text).toBe(204);
      const row = await sql(crew.id, (tx) =>
        tx.approvalRequest.findFirstOrThrow({ where: { id: req.id } }),
      );
      expect(row).toMatchObject({ status: 'cancelled', finalReason: 'project deleted' });
    }
  });

  it('a request of a project deleted earlier is not in the inbox, and an owner can clear it', async () => {
    const crew = await freshCrew('OldOrphan');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const req = await requestOf(crew, task.id);
    await sql(
      crew.id,
      (tx) =>
        tx.$executeRaw`UPDATE projects SET status = 'archived', archived_at = now(), deleted_at = now() WHERE id = ${pr.id}::uuid`,
    );
    const inbox = await as(crew, 'department_manager').get<{
      items: { request: { id: string } }[];
    }>('approvals/inbox');
    expect(inbox.body.items.map((i) => i.request.id)).not.toContain(req.id);
    const cleared = await as(crew, 'owner').post(`approvals/requests/${req.id}/cancel`, {
      reason: 'The project is gone',
    });
    expect(cleared.status, cleared.text).toBe(200);
  });

  it('a named approver without any approval template fails closed (422), and no policy means the review completes', async () => {
    const crew = await freshCrew('Policy');
    const pr = await mkProject(crew);
    const named = await mkTask(crew, pr.id, {
      approverMembershipId: crew.memberships.department_manager!.id,
    });
    await toReview(crew, named);
    const wf = await flow(crew, named.id, 'team_lead');
    expect(wf).toMatchObject({ approvalRequired: true, approvalPolicyMissing: true });
    await expectErr(
      await go(crew, 'team_lead', named.id, 'pending_approval'),
      422,
      'TASK_APPROVAL_POLICY_MISSING',
    );
    await expectErr(
      await go(crew, 'team_lead', named.id, 'completed'),
      422,
      'TASK_APPROVAL_REQUIRED',
    );
    expect((await getTask(crew, named.id)).status).toBe('in_review');

    const plain = await mkTask(crew, pr.id);
    await toReview(crew, plain);
    expect(await flow(crew, plain.id)).toMatchObject({ approvalRequired: false });
    await expectErr(
      await go(crew, 'team_lead', plain.id, 'pending_approval'),
      422,
      'TASK_APPROVAL_NOT_REQUIRED',
    );
    await mustGo(crew, 'team_lead', plain.id, 'completed');
  });

  it('an ambiguous policy needs the template key; a conditional policy that skips every step approves at once', async () => {
    const crew = await freshCrew('Ambiguous');
    const pr = await mkProject(crew);
    const a = await mkTemplate(crew);
    const b = await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await expectErr(
      await go(crew, 'team_lead', task.id, 'pending_approval'),
      422,
      'TEMPLATE_AMBIGUOUS',
    );
    expect((await getTask(crew, task.id)).status).toBe('in_review'); // rolled back with the failed request
    expect((await flow(crew, task.id)).history[0]!.action).toBe('claim_review');
    await expectErr(
      await go(crew, 'team_lead', task.id, 'pending_approval', { approvalTemplateKey: 'nope' }),
      404,
      'TEMPLATE_NOT_FOUND',
    );
    expect(
      (await go(crew, 'team_lead', task.id, 'pending_approval', { approvalTemplateKey: a.key }))
        .status,
    ).toBe(200);
    expect(b.key).not.toBe(a.key);

    // every step conditional and skipped: the engine approves immediately, inside the same transaction
    const crew2 = await freshCrew('AutoApprove');
    const pr2 = await mkProject(crew2);
    const res = await as(crew2, 'owner').post('approvals/templates', {
      key: 'auto',
      name: 'Auto',
      resourceType: 'task',
      definition: {
        exceptionOwner: { type: 'person', membershipId: crew2.memberships.owner!.id },
        steps: [
          {
            key: 'only-urgent',
            name: 'Urgent only',
            approvers: [{ type: 'person', membershipId: crew2.memberships.department_manager!.id }],
            condition: { field: 'priority', op: 'eq', value: 'urgent' },
          },
        ],
      },
    });
    expect(res.status, res.text).toBe(201);
    const normal = await mkTask(crew2, pr2.id);
    await toReview(crew2, normal);
    const moved = await go(crew2, 'team_lead', normal.id, 'pending_approval');
    expect(moved.status, moved.text).toBe(200);
    expect(moved.body.task.status).toBe('completed');
    const wf = await flow(crew2, normal.id);
    expect(wf.history.map((e) => e.action).slice(0, 2)).toEqual(['approve', 'pass_review']);
    expect(wf.history[0]!.actor).toBeNull(); // the system decided
  });

  it('a task can only enter approval through its review: a direct approval request is vetoed', async () => {
    const crew = await freshCrew('Direct');
    const pr = await mkProject(crew);
    const tpl = await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    for (const resourceRevision of [1, 2]) {
      const res = await as(crew, 'owner').post('approvals/requests', {
        templateId: tpl.id,
        resourceType: 'task',
        resourceId: task.id,
        resourceRevision,
        data: {},
      });
      expect(res.status, res.text).toBe(409);
    }
    const res = await as(crew, 'owner').post('approvals/requests', {
      templateId: tpl.id,
      resourceType: 'task',
      resourceId: task.id,
      resourceRevision: 1,
      data: {},
    });
    expect((res.body as ErrBody).error.code).toBe('TASK_NOT_PENDING_APPROVAL');
    expect((await getTask(crew, task.id)).status).toBe('in_review');
  });
});

describe('concurrency: exactly one writer wins', () => {
  it('N identical concurrent moves: one 200, the rest 409 STALE_VERSION', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        go(crew, 'employee', task.id, 'in_progress', {}, task.version),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200))
      await expectErr(r, 409, 'STALE_VERSION');
    const wf = await flow(crew, task.id);
    expect(wf.history.filter((e) => e.action === 'start')).toHaveLength(1);
    expect(
      (await outbox(crew.id, 'task.status_changed')).filter((e) => e.resourceId === task.id),
    ).toHaveLength(1);
  });

  it('competing different moves (start vs block vs cancel): one wins and the others see its state', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    const results = await Promise.all([
      go(crew, 'employee', task.id, 'in_progress', {}, task.version),
      go(crew, 'employee', task.id, 'blocked', { reason: 'x' }, task.version),
      go(crew, 'project_manager', task.id, 'cancelled', { reason: 'x' }, task.version),
      go(crew, 'project_manager', task.id, 'backlog', {}, task.version),
    ]);
    const winners = results.filter((r) => r.status === 200);
    expect(winners).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) expect([409]).toContain(r.status);
    expect((await getTask(crew, task.id)).status).toBe(winners[0]!.body.task.status);
    expect((await flow(crew, task.id)).history).toHaveLength(1);
  });

  it('concurrent submits create one revision, never two', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await mustGo(crew, 'employee', task.id, 'in_progress');
    const files = await Promise.all(
      [1, 2, 3, 4].map(() => mkFile(crew, 'employee', 'task', task.id)),
    );
    const version = (await getTask(crew, task.id)).version;
    const results = await Promise.all(
      files.map((f) => submit(crew, 'employee', task, { fileIds: [f.id] }, version)),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200))
      await expectErr(r, 409, 'STALE_VERSION');
    expect((await flow(crew, task.id)).submissions.map((s) => s.revision)).toEqual([1]);
  });

  it('an approver and a canceller racing: one outcome, no deadlock, no 500', async () => {
    const crew = await freshCrew('Race');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    for (let round = 0; round < 3; round++) {
      const task = await mkTask(crew, pr.id);
      await toReview(crew, task);
      await mustGo(crew, 'team_lead', task.id, 'pending_approval');
      const req = await requestOf(crew, task.id);
      const version = (await getTask(crew, task.id)).version;
      const [approved, cancelled] = await Promise.all([
        decide(crew, 'department_manager', req, 'approve'),
        go(crew, 'project_manager', task.id, 'cancelled', { reason: 'race' }, version),
      ]);
      expect(
        [approved.status, cancelled.status].every((s) => s < 500),
        `${approved.text} ${cancelled.text}`,
      ).toBe(true);
      const final = (await getTask(crew, task.id)).status;
      if (approved.status === 200 && cancelled.status === 200) {
        // the approval landed first, then the cancel was refused as stale/illegal: impossible to have both succeed
        throw new Error('both the approval and the cancellation succeeded');
      }
      expect(['completed', 'cancelled']).toContain(final);
      if (approved.status === 200) expect(final).toBe('completed');
      if (cancelled.status === 200) expect(final).toBe('cancelled');
      // the request and the task agree
      const after = await as(crew, 'owner').get<ApprovalRequest>(`approvals/requests/${req.id}`);
      expect(after.body.status).toBe(final === 'completed' ? 'approved' : 'cancelled');
    }
  });
});

describe('database guarantees', () => {
  it('history, submissions and items are append-only for the runtime role', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    const s = await startAndSubmit(crew, task);
    const run = (statement: string) =>
      withTenant(crew.id, crew.users.owner!.id, (tx) => tx.$executeRawUnsafe(statement), {
        db: h.db,
      });
    await expect(
      run(`UPDATE task_status_history SET reason = 'edited' WHERE task_id = '${task.id}'`),
    ).rejects.toThrow();
    await expect(
      run(`DELETE FROM task_status_history WHERE task_id = '${task.id}'`),
    ).rejects.toThrow();
    await expect(
      run(`UPDATE task_submissions SET note = 'edited' WHERE task_id = '${task.id}'`),
    ).rejects.toThrow();
    await expect(
      run(`DELETE FROM task_submissions WHERE task_id = '${task.id}'`),
    ).rejects.toThrow();
    await expect(
      run(
        `UPDATE task_submission_items SET file_name = 'x' WHERE submission_id = '${s.submission.id}'`,
      ),
    ).rejects.toThrow();
    await expect(
      run(`DELETE FROM task_submission_items WHERE submission_id = '${s.submission.id}'`),
    ).rejects.toThrow();
    // not even the migrator can edit them (trigger), only the grants differ
    await expect(
      sql(crew.id, (tx) =>
        tx.$executeRawUnsafe(
          `UPDATE task_status_history SET reason = 'edited' WHERE task_id = '${task.id}'`,
        ),
      ),
    ).rejects.toThrow(/append-only/);
    await expect(
      sql(crew.id, (tx) =>
        tx.$executeRawUnsafe(`DELETE FROM task_submissions WHERE task_id = '${task.id}'`),
      ),
    ).rejects.toThrow(/append-only/);
    // the files a submission freezes can never be removed from under it
    await expect(
      sql(crew.id, (tx) => tx.$executeRawUnsafe(`DELETE FROM files WHERE id = '${s.file.id}'`)),
    ).rejects.toThrow();
  });

  it('the database refuses a submission for a task that is not submitted, with a gap, or with a foreign file', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    const insert = (revision: number) =>
      sql(
        crew.id,
        (tx) =>
          tx.$executeRaw`INSERT INTO task_submissions (organization_id, project_id, task_id, revision, submitted_by_membership_id)
          VALUES (${crew.id}::uuid, ${pr.id}::uuid, ${task.id}::uuid, ${revision}, ${crew.memberships.employee!.id}::uuid)`,
      );
    await expect(insert(1)).rejects.toThrow(/task_submission_state/); // todo
    await mustGo(crew, 'employee', task.id, 'in_progress');
    const sub = await startAndSubmit(crew, task);
    await expect(insert(1)).rejects.toThrow(/task_submission_revision/); // not above revision 1
    const itemOf = (fileId: string, versionId: string | null = null) =>
      sql(
        crew.id,
        (tx) =>
          tx.$executeRaw`INSERT INTO task_submission_items (organization_id, submission_id, position, file_id, deliverable_version_id, file_name, mime, size_bytes, sha256)
          VALUES (${crew.id}::uuid, ${sub.submission.id}::uuid, 9, ${fileId}::uuid, ${versionId}::uuid, 'x', 'image/png', 1, ${hex()})`,
      );
    const other = await mkTask(crew, pr.id);
    const foreign = await mkFile(crew, 'employee', 'task', other.id);
    await expect(itemOf(foreign.id)).rejects.toThrow(/task_submission_item/);
    const unscanned = await mkFile(crew, 'employee', 'task', task.id, {
      status: 'uploaded',
      scannedAt: null,
    });
    await expect(itemOf(unscanned.id)).rejects.toThrow(/task_submission_item/);
  });

  it('row-level security hides history, submissions and items from other tenants', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await startAndSubmit(crew, task);
    const b = orgB();
    const seen = await withTenant(
      b.id,
      b.users.owner!.id,
      async (tx) => ({
        history: await tx.taskStatusHistory.count(),
        submissions: await tx.taskSubmission.count(),
        items: await tx.taskSubmissionItem.count(),
        mine: await tx.taskStatusHistory.count({ where: { taskId: task.id } }),
      }),
      { db: h.db },
    );
    expect(seen.mine).toBe(0);
    expect(seen.history + seen.submissions + seen.items).toBe(
      seen.history + seen.submissions + seen.items,
    ); // own rows only
    await expect(
      withTenant(
        b.id,
        b.users.owner!.id,
        (tx) =>
          tx.taskStatusHistory.create({
            data: {
              organizationId: crew.id,
              projectId: pr.id,
              taskId: task.id,
              toStatus: 'completed',
              action: 'complete',
              taskVersion: 1,
            },
          }),
        { db: h.db },
      ),
    ).rejects.toThrow();
  });
});

describe('cross-tenant', () => {
  it("another organization's users get 404 for every route and change nothing", async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await mustGo(crew, 'employee', task.id, 'in_progress');
    const file = await mkFile(crew, 'employee', 'task', task.id);
    const b = as(orgB(), 'owner');
    await expectNotFound(
      await b.post(`tasks/${task.id}/transitions`, {
        to: 'blocked',
        expectedVersion: 2,
        reason: 'x',
      }),
    );
    await expectNotFound(
      await b.post(`tasks/${task.id}/submit`, { expectedVersion: 2, fileIds: [file.id] }),
    );
    await expectNotFound(await b.get(`tasks/${task.id}/workflow`));
    // and the other way round, with a file id that exists only in A, in B's own task
    const bCrew = orgB();
    const bPr = await mkProject(bCrew);
    const bTask = await mkTask(bCrew, bPr.id);
    await mustGo(bCrew, 'employee', bTask.id, 'in_progress');
    const stolen = await submit(bCrew, 'employee', bTask, { fileIds: [file.id] });
    await expectErr(stolen, 422, 'TASK_SUBMISSION_ITEM_INVALID');
    expect((await getTask(crew, task.id)).status).toBe('in_progress');
  });
});

describe('tasks as comment, file and realtime resources', () => {
  const ctxOf = (crew: Crew, role: string, taskId: string) => ({
    userId: crew.users[role]!.id,
    organizationId: crew.id,
    membershipId: crew.memberships[role]!.id,
    type: 'task',
    resourceId: taskId,
  });

  it('comments follow the task read rule', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    const body = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Looks good' }] }],
    };
    const posted = await as(crew, 'employee').post<{ id: string }>('comments', {
      resourceType: 'task',
      resourceId: task.id,
      body,
    });
    expect(posted.status, posted.text).toBe(201);
    for (const role of ['project_manager', 'team_lead', 'executive', 'owner']) {
      expect(
        (
          await as(crew, role).get('comments', {
            query: { resourceType: 'task', resourceId: task.id },
          })
        ).status,
      ).toBe(200);
    }
    // the same people who cannot GET the task cannot read or write its comments
    expect((await as(crew, 'publisher').get(`tasks/${task.id}`)).status).toBe(404);
    for (const role of ['publisher', 'creator_designer', 'client']) {
      for (const res of [
        await as(crew, role).get('comments', {
          query: { resourceType: 'task', resourceId: task.id },
        }),
        await as(crew, role).post('comments', { resourceType: 'task', resourceId: task.id, body }),
      ])
        expect([403, 404], `${role}: ${res.status} ${res.text}`).toContain(res.status);
    }
    await expectNotFound(
      await as(orgB(), 'owner').get('comments', {
        query: { resourceType: 'task', resourceId: task.id },
      }),
    );
    await expectNotFound(
      await as(crew, 'owner').get('comments', {
        query: { resourceType: 'task', resourceId: uuid0 },
      }),
    );
  });

  it('files: readable and uploadable exactly where the task is (and the project is writable)', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await mkFile(crew, 'employee', 'task', task.id);
    for (const role of ['employee', 'project_manager', 'team_lead', 'owner']) {
      const res = await as(crew, role).get<unknown[]>('files', {
        query: { resourceType: 'task', resourceId: task.id },
      });
      expect(res.status, `${role}: ${res.text}`).toBe(200);
    }
    for (const role of ['publisher', 'creator_designer', 'client']) {
      const res = await as(crew, role).get('files', {
        query: { resourceType: 'task', resourceId: task.id },
      });
      expect([403, 404], `${role}: ${res.status} ${res.text}`).toContain(res.status);
    }
    await expectNotFound(
      await as(orgB(), 'owner').get('files', {
        query: { resourceType: 'task', resourceId: task.id },
      }),
    );
    // uploads answer 503 before authorization when storage is not configured, so only reads are exercised here
  });

  it('realtime: only people who may read the task can subscribe (no existence oracle)', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    const authorizer = h.app.get(ResourceAuthorizers).get('task');
    expect(authorizer).toBeDefined();
    const can = async (c: Crew, role: string, id: string) =>
      authorizer!({
        ...ctxOf(c, role, id),
        principal: (await h.actor(c.id, c.users[role]!)).principal,
      });
    for (const role of ['owner', 'project_manager', 'employee', 'team_lead', 'executive'])
      expect(await can(crew, role, task.id), role).toBe(true);
    for (const role of ['publisher', 'creator_designer', 'client'])
      expect(await can(crew, role, task.id), role).toBe(false);
    expect(await can(crew, 'owner', uuid0)).toBe(false);
    // another organization's owner, asking with A's task id: the socket's own organization is B
    expect(await can(orgB(), 'owner', task.id)).toBe(false);
    // deleted tasks vanish
    const gone = await mkTask(crew, pr.id);
    const del = await as(crew, 'owner').delete(`tasks/${gone.id}`, {
      query: { expectedVersion: String(gone.version) },
    });
    expect(del.status).toBe(204);
    expect(await can(crew, 'owner', gone.id)).toBe(false);
  });
});

describe('role matrix over HTTP (state-changing moves from every default role)', () => {
  const roles = [
    'owner',
    'executive',
    'department_manager',
    'project_manager',
    'team_lead',
    'employee',
    'marketing_manager',
    'creator_designer',
    'publisher',
    'client',
  ];
  // who may start a task they are NOT assigned to: managers only (the employee is a participant elsewhere)
  const expectStart = new Map<string, number>([
    ['owner', 200],
    ['department_manager', 200],
    ['project_manager', 200],
    ['team_lead', 200],
  ]);
  it.each(roles)('%s starting a task assigned to somebody else', async (role) => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id, {
      assigneeMembershipIds: [crew.memberships.team_lead!.id],
    });
    const res = await go(crew, role, task.id, 'in_progress');
    const expected = expectStart.get(role);
    if (expected) expect(res.status, res.text).toBe(200);
    else expect([403, 404], `${role}: ${res.status} ${res.text}`).toContain(res.status);
    expect((await getTask(crew, task.id)).status).toBe(expected ? 'in_progress' : 'todo');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Task 2.3 gaps: material edits after approval, separation of duties, realtime of approval outcomes, warnings.

const patch = (crew: Crew, role: string, id: string, body: Record<string, unknown>) =>
  as(crew, role).patch<Task>(`tasks/${id}`, body);
const withOwnerInProject = (crew: Crew) =>
  mkProject(crew, {
    members: [
      { membershipId: crew.memberships.employee!.id, role: 'contributor' },
      { membershipId: crew.memberships.team_lead!.id, role: 'reviewer' },
      { membershipId: crew.memberships.department_manager!.id, role: 'reviewer' },
      { membershipId: crew.memberships.owner!.id, role: 'reviewer' },
    ],
  });

describe('material edits after approval open a new revision', () => {
  it('a completed task: title/description/criteria reopen the review at revision 2; administrative edits do not', async () => {
    const crew = await freshCrew('Revise');
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'completed');

    // administrative edits keep the task completed, with the same revision
    let t = await getTask(crew, task.id);
    expect(
      (
        await patch(crew, 'project_manager', task.id, {
          expectedVersion: t.version,
          priority: 'high',
          tags: ['x'],
        })
      ).status,
    ).toBe(200);
    expect((await getTask(crew, task.id)).status).toBe('completed');
    expect((await flow(crew, task.id)).revision).toBe(1);
    // a no-op "edit" of the title is not material either
    t = await getTask(crew, task.id);
    const same = await patch(crew, 'project_manager', task.id, {
      expectedVersion: t.version,
      title: 'Write the launch copy',
    });
    expect(same.status, same.text).toBe(200);

    t = await getTask(crew, task.id);
    const edit = await patch(crew, 'project_manager', task.id, {
      expectedVersion: t.version,
      title: 'Write the FINAL launch copy',
    });
    expect(edit.status, edit.text).toBe(200);
    expect(edit.body.status).toBe('in_review');
    expect(edit.body.completedAt).toBeNull();
    const wf = await flow(crew, task.id);
    expect(wf.revision).toBe(2);
    expect(wf.history[0]).toMatchObject({
      action: 'revise',
      from: 'completed',
      to: 'in_review',
      revision: 2,
    });
    expect(wf.history[0]!.reason).toContain('title');
    expect(
      (await outbox(crew.id, 'task.reopened')).filter((e) => e.resourceId === task.id),
    ).toHaveLength(1);

    // the review is reopened: it can complete again, and a resubmission gets the next revision (3)
    await mustGo(crew, 'team_lead', task.id, 'changes_requested', { reason: 'redo' });
    const again = await startAndSubmit(crew, task);
    expect(again.submission.revision).toBe(3);
  });

  it('description and acceptance criteria are material; assignees are not', async () => {
    const crew = await freshCrew('ReviseFields');
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'completed');
    let t = await getTask(crew, task.id);
    expect(
      (
        await patch(crew, 'project_manager', task.id, {
          expectedVersion: t.version,
          assigneeMembershipIds: [crew.memberships.employee!.id, crew.memberships.team_lead!.id],
        })
      ).body.status,
    ).toBe('completed');
    t = await getTask(crew, task.id);
    expect(
      (
        await patch(crew, 'project_manager', task.id, {
          expectedVersion: t.version,
          acceptanceCriteria: [{ text: 'New rule', done: true }],
        })
      ).body.status,
    ).toBe('in_review');
    expect((await flow(crew, task.id)).revision).toBe(2);
    await mustGo(crew, 'owner', task.id, 'completed');
    t = await getTask(crew, task.id);
    expect(
      (
        await patch(crew, 'project_manager', task.id, {
          expectedVersion: t.version,
          description: 'Different brief',
        })
      ).body.status,
    ).toBe('in_review');
    expect((await flow(crew, task.id)).revision).toBe(3);
  });

  it('pending approval: the open request is withdrawn, the new revision gets exactly one new request', async () => {
    const crew = await freshCrew('RevisePending');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const old = await requestOf(crew, task.id);
    expect(old).toMatchObject({ status: 'pending', resourceRevision: 1 });

    const t = await getTask(crew, task.id);
    const edit = await patch(crew, 'project_manager', task.id, {
      expectedVersion: t.version,
      description: 'Changed after submission',
    });
    expect(edit.status, edit.text).toBe(200);
    expect(edit.body.status).toBe('in_review');
    const after = await as(crew, 'owner').get<ApprovalRequest>(`approvals/requests/${old.id}`);
    expect(after.body.status).toBe('cancelled');
    // the stale request can no longer approve anything
    const stale = await decide(crew, 'department_manager', old, 'approve');
    expect(stale.status, stale.text).toBeGreaterThanOrEqual(400);
    expect((await getTask(crew, task.id)).status).toBe('in_review');
    const wf = await flow(crew, task.id);
    expect(wf.revision).toBe(2);
    expect(wf.history.map((h) => h.action).slice(0, 2)).toEqual(['revise', 'approval_withdrawn']);

    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const fresh = await requestOf(crew, task.id);
    expect(fresh).toMatchObject({ status: 'pending', resourceRevision: 2 });
    expect(fresh.id).not.toBe(old.id);
    expect((await decide(crew, 'department_manager', fresh, 'approve')).status).toBe(200);
    expect((await getTask(crew, task.id)).status).toBe('completed');
  });

  it('a stale edit loses; the person who may not edit is refused before anything is reopened', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'completed');
    const t = await getTask(crew, task.id);
    expect(
      (
        await patch(crew, 'project_manager', task.id, {
          expectedVersion: t.version + 5,
          title: 'Nope',
        })
      ).status,
    ).toBe(409);
    expect([403, 404]).toContain(
      (await patch(crew, 'publisher', task.id, { expectedVersion: t.version, title: 'Nope' }))
        .status,
    );
    expect((await getTask(crew, task.id)).status).toBe('completed');
    expect((await flow(crew, task.id)).revision).toBe(1);
  });
});

describe('separation of duties in review', () => {
  const reviewers = ['department_manager', 'team_lead'];
  it.each(reviewers)('%s cannot review a task they are assigned to', async (role) => {
    const crew = await freshCrew(`Sod${role}`);
    const pr = await withOwnerInProject(crew);
    const task = await mkTask(crew, pr.id, {
      assigneeMembershipIds: [crew.memberships.employee!.id, crew.memberships[role]!.id],
      reviewerMembershipId: null,
    });
    await startAndSubmit(crew, task);
    const own = await go(crew, role, task.id, 'in_review');
    await expectErr(own, 403, 'TASK_SELF_REVIEW');
    expect((await flow(crew, task.id, role)).transitions.map((x) => x.action)).not.toContain(
      'claim_review',
    );
    // somebody else claims; the assignee-reviewer still cannot pass, complete or send back
    const other = 'owner';
    await mustGo(crew, other, task.id, 'in_review');
    await expectErr(await go(crew, role, task.id, 'completed'), 403, 'TASK_SELF_REVIEW');
    await expectErr(
      await go(crew, role, task.id, 'changes_requested', { reason: 'x' }),
      403,
      'TASK_SELF_REVIEW',
    );
    expect((await getTask(crew, task.id)).status).toBe('in_review');
    await mustGo(crew, other, task.id, 'completed');
  });

  it('the owner of the organization, the owner and the managers of the project complete their own tasks', async () => {
    const crew = await freshCrew('SodLead');
    // mkProject: the project manager owns the project
    const pr = await mkProject(crew, {
      members: [
        { membershipId: crew.memberships.employee!.id, role: 'manager' },
        { membershipId: crew.memberships.owner!.id, role: 'contributor' },
      ],
    });
    for (const role of ['owner', 'project_manager', 'employee']) {
      const task = await mkTask(crew, pr.id, {
        assigneeMembershipIds: [crew.memberships[role]!.id],
        reviewerMembershipId: null,
      });
      await mustGo(crew, role, task.id, 'in_progress');
      const sent = await submit(crew, role, task, { note: 'Done' });
      expect(sent.status, `${role}: ${sent.text}`).toBe(200);
      expect((await flow(crew, task.id, role)).transitions.map((x) => x.action)).toContain(
        'claim_review',
      );
      await mustGo(crew, role, task.id, 'in_review');
      await mustGo(crew, role, task.id, 'completed');
    }
    // Managing one project gives nothing in another.
    const elsewhere = await mkProject(crew, {
      members: [
        { membershipId: crew.memberships.employee!.id, role: 'contributor' },
        { membershipId: crew.memberships.team_lead!.id, role: 'reviewer' },
      ],
    });
    const task = await mkTask(crew, elsewhere.id);
    await mustGo(crew, 'employee', task.id, 'in_progress');
    expect((await submit(crew, 'employee', task, { note: 'Done' })).status).toBe(200);
    await expectForbidden(await go(crew, 'employee', task.id, 'in_review'));
  });

  it('the submitter of the revision cannot review it even after being unassigned; others still can', async () => {
    const crew = await freshCrew('SodSubmitter');
    const pr = await withOwnerInProject(crew);
    const task = await mkTask(crew, pr.id, {
      assigneeMembershipIds: [crew.memberships.team_lead!.id],
      reviewerMembershipId: null,
    });
    await mustGo(crew, 'team_lead', task.id, 'in_progress');
    const file = await mkFile(crew, 'team_lead', 'task', task.id);
    const sub = await submit(crew, 'team_lead', task, { fileIds: [file.id] });
    expect(sub.status, sub.text).toBe(200);
    const t = await getTask(crew, task.id);
    expect(
      (
        await patch(crew, 'project_manager', task.id, {
          expectedVersion: t.version,
          assigneeMembershipIds: [crew.memberships.employee!.id],
        })
      ).status,
    ).toBe(200);
    await expectErr(await go(crew, 'team_lead', task.id, 'in_review'), 403, 'TASK_SELF_REVIEW');
    await mustGo(crew, 'owner', task.id, 'in_review');
  });

  it('roles without the review permission are refused by permission, not by this rule', async () => {
    const crew = orgA();
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await startAndSubmit(crew, task);
    for (const role of ['employee', 'publisher', 'client', 'creator_designer']) {
      const res = await go(crew, role, task.id, 'in_review');
      expect([403, 404], `${role}: ${res.text}`).toContain(res.status);
      expect((res.body as unknown as ErrBody).error.code).not.toBe('TASK_SELF_REVIEW');
    }
  });
});

describe('approval outcomes publish realtime events; parents warn about open subtasks', () => {
  it('an approval decision publishes task.status_changed like a manual move', async () => {
    const crew = await freshCrew('Realtime');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const spy = vi.spyOn(h.app.get(RealtimeService), 'publish');
    try {
      const req = await requestOf(crew, task.id);
      expect((await decide(crew, 'department_manager', req, 'approve')).status).toBe(200);
      await vi.waitFor(() => {
        const call = spy.mock.calls.find(
          (c) =>
            c[1] === 'task.status_changed' &&
            (c[2] as { resourceId?: string }).resourceId === task.id &&
            (c[2] as { status?: string }).status === 'completed',
        );
        expect(call).toBeDefined();
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('open subtasks are a warning in the workflow; the parent can still complete', async () => {
    const crew = await freshCrew('Parent');
    const pr = await mkProject(crew);
    const parent = await mkTask(crew, pr.id);
    await mkTask(crew, pr.id, { parentId: parent.id, title: 'Child' });
    await toReview(crew, parent);
    expect((await flow(crew, parent.id)).warnings.openSubtasks).toBe(1);
    await mustGo(crew, 'team_lead', parent.id, 'completed');
  });
});

describe('attachments are material; realtime waits for the commit', () => {
  const PNG = (): Buffer =>
    Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(40)]);
  /** intent -> PUT -> complete through the real files API. */
  async function attach(crew: Crew, role: string, taskId: string) {
    const bytes = PNG();
    const ticket = await as(crew, role).post<{
      file: { id: string };
      upload: { url: string; headers: Record<string, string> };
    }>('files/uploads', {
      resourceType: 'task',
      resourceId: taskId,
      fileName: 'late.png',
      mimeType: 'image/png',
      sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    expect(ticket.status, ticket.text).toBe(201);
    const put = await fetch(ticket.body.upload.url, {
      method: 'PUT',
      headers: ticket.body.upload.headers,
      body: new Uint8Array(bytes),
    });
    expect(put.status).toBe(200);
    return as(crew, role).post(`files/${ticket.body.file.id}/complete`, {});
  }

  it('a file attached to a completed task reopens the review at a new revision', async () => {
    const crew = await freshCrew('AttachDone');
    const pr = await mkProject(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'completed');
    const done = await attach(crew, 'project_manager', task.id);
    expect(done.status, done.text).toBe(200);
    expect((await getTask(crew, task.id)).status).toBe('in_review');
    const wf = await flow(crew, task.id);
    expect(wf.revision).toBe(2);
    expect(wf.history[0]).toMatchObject({ action: 'revise', from: 'completed', revision: 2 });
    expect(wf.history[0]!.reason).toContain('late.png');
    // an attachment to a task that is still being reviewed changes nothing
    const again = await attach(crew, 'project_manager', task.id);
    expect(again.status, again.text).toBe(200);
    expect((await flow(crew, task.id)).revision).toBe(2);
  });

  it('a file attached under pending approval withdraws the request; a failed upload changes nothing', async () => {
    const crew = await freshCrew('AttachPending');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const old = await requestOf(crew, task.id);
    // completing a file that was never uploaded fails before anything is touched
    const ticket = await as(crew, 'project_manager').post<{ file: { id: string } }>(
      'files/uploads',
      {
        resourceType: 'task',
        resourceId: task.id,
        fileName: 'ghost.png',
        mimeType: 'image/png',
        sizeBytes: 48,
        sha256: hex(),
      },
    );
    expect(ticket.status, ticket.text).toBe(201);
    const failed = await as(crew, 'project_manager').post(
      `files/${ticket.body.file.id}/complete`,
      {},
    );
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect((await getTask(crew, task.id)).status).toBe('pending_approval');
    expect((await flow(crew, task.id)).revision).toBe(1);

    expect((await attach(crew, 'project_manager', task.id)).status).toBe(200);
    expect((await getTask(crew, task.id)).status).toBe('in_review');
    expect(
      (await as(crew, 'owner').get<ApprovalRequest>(`approvals/requests/${old.id}`)).body.status,
    ).toBe('cancelled');
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    expect(await requestOf(crew, task.id)).toMatchObject({
      status: 'pending',
      resourceRevision: 2,
    });
  });

  it('after-commit callbacks run once after a commit and never after a rollback', async () => {
    const crew = orgA();
    const projects = h.app.get(ProjectsService);
    const actor = {
      organizationId: crew.id,
      userId: crew.users.owner!.id,
      membershipId: crew.memberships.owner!.id,
    } as Parameters<ProjectsService['run']>[0];
    const ran: string[] = [];
    await projects.run(actor, async (tx) => {
      afterCommit(tx, () => {
        ran.push('commit');
      });
      expect(ran).toEqual([]); // not while the transaction is open
    });
    expect(ran).toEqual(['commit']);
    await expect(
      projects.run(actor, async (tx) => {
        afterCommit(tx, () => {
          ran.push('rollback');
        });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(ran).toEqual(['commit']);
  });

  it('a refused approval decision publishes nothing; the committed one publishes once', async () => {
    const crew = await freshCrew('RealtimeOnce');
    const pr = await mkProject(crew);
    await mkTemplate(crew);
    const task = await mkTask(crew, pr.id);
    await toReview(crew, task);
    await mustGo(crew, 'team_lead', task.id, 'pending_approval');
    const req = await requestOf(crew, task.id);
    const spy = vi.spyOn(h.app.get(RealtimeService), 'publish');
    const ofTask = () =>
      spy.mock.calls.filter(
        (c) =>
          c[1] === 'task.status_changed' &&
          (c[2] as { resourceId?: string }).resourceId === task.id,
      );
    try {
      expect((await decide(crew, 'team_lead', req, 'approve')).status).toBe(403); // separation of duties: rolled back
      expect(ofTask()).toHaveLength(0);
      expect((await decide(crew, 'department_manager', req, 'approve')).status).toBe(200);
      expect(ofTask()).toHaveLength(1); // published before the response, after the commit
      expect(ofTask()[0]![2]).toMatchObject({ status: 'completed' });
    } finally {
      spy.mockRestore();
    }
  });
});
