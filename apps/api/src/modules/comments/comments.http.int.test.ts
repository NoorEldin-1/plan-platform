import 'reflect-metadata';
import { withSystem, withTenant } from '@plan/database';
import {
  expectForbidden,
  expectNotFound,
  expectUnauthorized,
  type ActingClient,
} from '@plan/testing';
import { moveProject } from '../../testing/move-project.js';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { ResourceAuthorizers } from '../../realtime/resource-authorizers.js';
import { RealtimeService } from '../../realtime/realtime.service.js';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';

// Task 2.8: comments, mentions, history and activity against the real module stack and a real PostgreSQL.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

interface ErrBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
    correlationId: string;
  };
}
const err = (res: { body: unknown }): ErrBody['error'] => (res.body as ErrBody).error;
async function expectErr(
  res: { status: number; body: unknown; text: string },
  status: number,
  code: string,
): Promise<void> {
  expect(res.status, res.text).toBe(status);
  expect(err(res).code, res.text).toBe(code);
}

interface Doc {
  type: 'doc';
  content: unknown[];
}
interface Comment {
  id: string;
  resourceType: string;
  resourceId: string;
  parentId: string | null;
  author: { userId: string; displayName: string } | null;
  body: Doc | null;
  text: string | null;
  mentions: string[];
  editedAt: string | null;
  deletedAt: string | null;
  version: number;
  capabilities: { edit: boolean; delete: boolean };
}
interface Thread extends Comment {
  replies: Comment[];
}
interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
interface Activity {
  id: string;
  operation: string;
  resourceType: string;
  resourceId: string | null;
  actor: { userId: string; displayName: string } | null;
}

type Role = keyof typeof h.fx.orgA.users;
const A = (): string => h.fx.orgA.id;
const as = (role: Role, org = h.fx.orgA): ActingClient => h.api.as(org.users[role], org.id);
const uid = (role: Role): string => h.fx.orgA.users[role].id;
const uuid0 = '00000000-0000-4000-8000-000000000000';

const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, marks?: unknown[]) => ({
  type: 'text',
  text,
  ...(marks ? { marks } : {}),
});
const doc = (...content: unknown[]): Doc => ({ type: 'doc', content });
const say = (text: string): Doc => doc(p(t(text)));
const mention = (id: string, label = 'x') => ({ type: 'mention', attrs: { id, label } });

let seq = 0;
const code = (): string =>
  `C${String(++seq).padStart(3, '0')}${Math.floor(Math.random() * 9)}`.slice(0, 6);

async function project(over: Record<string, unknown> = {}): Promise<{ id: string }> {
  const res = await as('owner').post<{ id: string }>('projects', {
    title: 'Comments project',
    code: code(),
    ownerMembershipId: h.fx.orgA.memberships.project_manager.id,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    // a project everybody in the organization reads: everybody is on its team
    ...(over.visibility === 'org'
      ? {
          members: Object.entries(h.fx.orgA.memberships)
            .filter(([role]) => role !== 'client' && role !== 'project_manager')
            .map(([, m]) => ({ membershipId: m.id, role: 'contributor' })),
        }
      : {}),
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

async function post(
  api: ActingClient,
  resourceId: string,
  body: Doc = say('hello'),
  extra: Record<string, unknown> = {},
  resourceType = 'project',
): Promise<Comment> {
  const res = await api.post<Comment>('comments', { resourceType, resourceId, body, ...extra });
  expect(res.status, res.text).toBe(201);
  return res.body;
}

const notifyEvents = async (orgId: string, since: Date, resourceId?: string) =>
  withSystem(
    (tx) =>
      tx.outboxEvent.findMany({
        where: {
          eventType: 'notification.requested',
          createdAt: { gte: since },
          ...(resourceId ? { resourceId } : {}),
        },
        orderBy: { createdAt: 'asc' },
      }),
    { db: h.systemDb, context: { orgId } },
  );
const recipientsOf = (events: { payload: unknown }[]): string[] =>
  events.flatMap((e) =>
    ((e.payload as { recipients?: { userId: string }[] }).recipients ?? []).map((r) => r.userId),
  );
const audit = (orgId: string, operation: string) =>
  withSystem(
    (tx) => tx.auditLog.findMany({ where: { operation }, orderBy: { createdAt: 'asc' } }),
    { db: h.systemDb, context: { orgId } },
  );

describe('authentication and routing', () => {
  const routes: [string, string][] = [
    ['GET', 'comments'],
    ['POST', 'comments'],
    ['GET', 'comments/mention-candidates'],
    ['GET', `comments/${uuid0}`],
    ['GET', `comments/${uuid0}/history`],
    ['PATCH', `comments/${uuid0}`],
    ['DELETE', `comments/${uuid0}`],
    ['GET', `projects/${uuid0}/activity`],
    ['GET', 'activity'],
  ];
  it.each(routes)('%s /%s without a token is 401', async (method, path) => {
    const res = await h.api
      .anonymous(A())
      .request(method, path, { body: method === 'GET' ? undefined : {} });
    await expectUnauthorized(res);
  });

  it('needs a membership of the selected organization and project.read somewhere', async () => {
    const owner = h.fx.orgA.users.owner;
    expect((await h.api.as(owner, null).get('comments')).status).toBe(400);
    await expectForbidden(await h.api.as(owner, h.fx.orgB.id).get('comments'));
    const t0 = await h.freshOrg();
    await h.factories.role(t0.org.id, {
      key: 'nothing',
      name: 'Nothing',
      permissions: ['task.read'],
    });
    const nobody = await t0.addMember('nothing');
    const api = h.api.as(nobody.user, t0.org.id);
    await expectForbidden(
      await api.get('comments', { query: { resourceType: 'project', resourceId: uuid0 } }),
    );
    await expectForbidden(
      await api.post('comments', { resourceType: 'project', resourceId: uuid0, body: say('x') }),
    );
    await expectForbidden(await api.get(`projects/${uuid0}/activity`));
  });

  it('malformed ids are 400 INVALID_ID', async () => {
    for (const [m, path] of [
      ['GET', 'comments/nope'],
      ['GET', 'comments/nope/history'],
      ['PATCH', 'comments/nope'],
      ['DELETE', 'comments/nope'],
      ['GET', 'projects/nope/activity'],
    ] as const) {
      const res = await as('owner').request(m, path, {
        body: m === 'PATCH' ? { body: say('x') } : undefined,
      });
      await expectErr(res, 400, 'INVALID_ID');
    }
  });
});

describe('validation', () => {
  it('422 for malformed requests', async () => {
    const pr = await project();
    const o = as('owner');
    const bad: unknown[] = [
      {},
      { resourceType: 'project', resourceId: pr.id },
      { resourceType: 'Project!', resourceId: pr.id, body: say('x') },
      { resourceType: 'project', resourceId: 'nope', body: say('x') },
      { resourceType: 'project', resourceId: pr.id, body: 'text' },
      { resourceType: 'project', resourceId: pr.id, body: { type: 'paragraph', content: [] } },
      { resourceType: 'project', resourceId: pr.id, body: say('x'), parentId: 'nope' },
    ];
    for (const b of bad) await expectErr(await o.post('comments', b), 422, 'VALIDATION_FAILED');
    for (const q of [
      {},
      { resourceType: 'project' },
      { resourceType: 'project', resourceId: pr.id, limit: 0 },
      { resourceType: 'project', resourceId: pr.id, limit: 101 },
    ]) {
      await expectErr(await o.get('comments', { query: q }), 422, 'VALIDATION_FAILED');
    }
    await expectErr(
      await o.patch(`comments/${uuid0}`, { body: say('x'), expectedVersion: 0 }),
      422,
      'VALIDATION_FAILED',
    );
    await expectErr(
      await o.get('activity', { query: { resourceType: 'project' } }),
      422,
      'VALIDATION_FAILED',
    );
  });

  it('422 COMMENT_INVALID_BODY for empty, too deep, too long and mention-flooded documents', async () => {
    const pr = await project();
    const o = as('owner');
    const reason = async (body: unknown): Promise<unknown> => {
      const res = await o.post('comments', { resourceType: 'project', resourceId: pr.id, body });
      await expectErr(res, 422, 'COMMENT_INVALID_BODY');
      return err(res).details?.reason;
    };
    expect(await reason(doc())).toBe('EMPTY');
    expect(await reason(doc(p(t('   '))))).toBe('EMPTY');
    expect(await reason(doc({ type: 'script', content: [t('x')] }))).toBe('EMPTY');
    let deep: unknown = p(t('x'));
    for (let i = 0; i < 12; i += 1) deep = { type: 'blockquote', content: [deep] };
    expect(await reason(doc(deep))).toBe('TOO_DEEP');
    expect(await reason(doc(p(t('x'.repeat(10_001)))))).toBe('TOO_LARGE');
    expect(await reason(doc(p(...Array.from({ length: 51 }, () => mention(uid('owner'))))))).toBe(
      'TOO_MANY_MENTIONS',
    );
  });

  it('bad cursors are 400 INVALID_CURSOR', async () => {
    const pr = await project();
    await expectErr(
      await as('owner').get('comments', {
        query: { resourceType: 'project', resourceId: pr.id, cursor: 'garbage' },
      }),
      400,
      'INVALID_CURSOR',
    );
    await expectErr(
      await as('owner').get(`projects/${pr.id}/activity`, { query: { cursor: 'garbage' } }),
      400,
      'INVALID_CURSOR',
    );
  });
});

describe('sanitizing', () => {
  it('stores a rebuilt document: no scripts, no javascript: links, no unknown attributes', async () => {
    const pr = await project();
    const c = await post(
      as('owner'),
      pr.id,
      doc(
        { type: 'script', content: [t('alert(1)')] },
        { type: 'image', attrs: { src: 'x', onerror: 'alert(1)' } },
        p(
          t('<img src=x onerror=alert(1)>', [
            { type: 'link', attrs: { href: 'javascript:alert(1)' } },
          ]),
          t(' safe', [
            { type: 'link', attrs: { href: 'https://ok.example/a' } },
            { type: 'bold', attrs: { onclick: 'x' } },
          ]),
        ),
      ),
    );
    const stored = JSON.stringify(c.body);
    expect(stored).not.toMatch(/"script"|javascript:|"onclick"|"image"/);
    expect(stored).toContain('https://ok.example/a');
    expect(c.text).toBe('<img src=x onerror=alert(1)> safe');
    const row = await withSystem((tx) => tx.comment.findUniqueOrThrow({ where: { id: c.id } }), {
      db: h.systemDb,
      context: { orgId: A() },
    });
    expect(JSON.stringify(row.body)).toBe(stored);
  });
});

describe('create, read, reply', () => {
  it('creates, reads, lists newest first with nested replies and paginates', async () => {
    const pr = await project({ visibility: 'org' });
    const o = as('owner');
    const first = await post(o, pr.id, say('one'));
    const second = await post(as('employee'), pr.id, say('two'));
    const third = await post(o, pr.id, say('three'));
    const reply = await post(as('employee'), pr.id, say('re: one'), { parentId: first.id });
    expect(reply.parentId).toBe(first.id);
    expect(third.author?.userId).toBe(uid('owner'));
    expect(third.capabilities).toEqual({ edit: true, delete: true });
    expect(second.capabilities).toEqual({ edit: true, delete: true });

    const q = { resourceType: 'project', resourceId: pr.id, limit: 2 };
    const page1 = (await o.get<Page<Thread>>('comments', { query: q })).body;
    expect(page1.items.map((i) => i.id)).toEqual([third.id, second.id]);
    expect(page1.nextCursor).toBeTruthy();
    const page2 = (
      await o.get<Page<Thread>>('comments', { query: { ...q, cursor: page1.nextCursor! } })
    ).body;
    expect(page2.items.map((i) => i.id)).toEqual([first.id]);
    expect(page2.nextCursor).toBeNull();
    expect(page2.items[0]?.replies.map((r) => r.id)).toEqual([reply.id]);

    const got = (await as('employee').get<Comment>(`comments/${first.id}`)).body;
    expect(got.capabilities).toEqual({ edit: false, delete: false });
    expect(got.text).toBe('one');
  });

  it('422 COMMENT_INVALID_PARENT for replies to replies, other resources, deleted or missing comments', async () => {
    const pr = await project({ visibility: 'org' });
    const other = await project({ visibility: 'org' });
    const o = as('owner');
    const top = await post(o, pr.id);
    const child = await post(o, pr.id, say('c'), { parentId: top.id });
    const foreign = await post(o, other.id);
    const gone = await post(o, pr.id);
    expect((await o.delete(`comments/${gone.id}`)).status).toBe(204);
    for (const parentId of [child.id, foreign.id, gone.id, uuid0]) {
      await expectErr(
        await o.post('comments', {
          resourceType: 'project',
          resourceId: pr.id,
          body: say('x'),
          parentId,
        }),
        422,
        'COMMENT_INVALID_PARENT',
      );
    }
  });

  it('writes audit rows and outbox events; the audit summary never holds the text', async () => {
    const pr = await project();
    const c = await post(as('owner'), pr.id, say('top secret'));
    const rows = (await audit(A(), 'comment.create')).filter((r) => r.resourceId === c.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.summary).toMatchObject({
      projectId: pr.id,
      targetType: 'project',
      targetId: pr.id,
    });
    expect(JSON.stringify(rows[0]?.summary)).not.toContain('secret');
    const events = await withSystem(
      (tx) =>
        tx.outboxEvent.findMany({ where: { eventType: 'comment.created', resourceId: c.id } }),
      { db: h.systemDb, context: { orgId: A() } },
    );
    expect(events).toHaveLength(1);
  });

  it('publishes ids only to the resource room, and a failing publish never fails the request', async () => {
    const pr = await project();
    const spy = vi.spyOn(h.app.get(RealtimeService), 'publish').mockResolvedValue();
    try {
      const c = await post(as('owner'), pr.id);
      expect(spy).toHaveBeenCalledWith(`org:${A()}:res:project:${pr.id}`, 'comment.created', {
        commentId: c.id,
        resourceType: 'project',
        resourceId: pr.id,
        parentId: null,
        version: 1,
      });
      spy.mockRejectedValue(new Error('valkey down'));
      const again = await as('owner').post('comments', {
        resourceType: 'project',
        resourceId: pr.id,
        body: say('still works'),
      });
      expect(again.status).toBe(201);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('access control', () => {
  it('a project the caller cannot read looks exactly like a missing one', async () => {
    const hidden = await project({ visibility: 'members' });
    const c = await post(as('owner'), hidden.id, say('internal'));
    const emp = as('employee');
    const missing = await emp.get('comments', {
      query: { resourceType: 'project', resourceId: uuid0 },
    });
    const denied = await emp.get('comments', {
      query: { resourceType: 'project', resourceId: hidden.id },
    });
    await expectNotFound(denied);
    expect(err(denied)).toMatchObject({
      code: err(missing).code,
      message: err(missing).message,
    });
    await expectNotFound(
      await emp.post('comments', {
        resourceType: 'project',
        resourceId: hidden.id,
        body: say('x'),
      }),
    );
    for (const res of [
      await emp.get(`comments/${c.id}`),
      await emp.get(`comments/${c.id}/history`),
      await emp.patch(`comments/${c.id}`, { body: say('x') }),
      await emp.delete(`comments/${c.id}`),
      await emp.get('comments/mention-candidates', {
        query: { resourceType: 'project', resourceId: hidden.id },
      }),
      await emp.get('activity', { query: { resourceType: 'project', resourceId: hidden.id } }),
      await emp.get(`projects/${hidden.id}/activity`),
    ]) {
      await expectNotFound(res);
    }
    await expectNotFound(await as('executive').get(`comments/${c.id}`)); // a wide role opens nothing
    expect((await as('project_manager').get(`comments/${c.id}`)).status).toBe(200);
  });

  it('unknown resource types and missing resources are 404', async () => {
    await expectNotFound(
      await as('owner').get('comments', {
        query: { resourceType: 'spaceship', resourceId: uuid0 },
      }),
    );
    await expectNotFound(
      await as('owner').post('comments', {
        resourceType: 'task',
        resourceId: uuid0,
        body: say('x'),
      }),
    );
    await expectNotFound(await as('owner').get(`comments/${uuid0}`));
  });

  it("another organization's users see nothing and change nothing", async () => {
    const pr = await project({ visibility: 'org' });
    const c = await post(as('owner'), pr.id);
    const b = as('owner', h.fx.orgB);
    for (const res of [
      await b.get('comments', { query: { resourceType: 'project', resourceId: pr.id } }),
      await b.post('comments', { resourceType: 'project', resourceId: pr.id, body: say('x') }),
      await b.get(`comments/${c.id}`),
      await b.get(`comments/${c.id}/history`),
      await b.patch(`comments/${c.id}`, { body: say('hijack') }),
      await b.delete(`comments/${c.id}`),
      await b.get(`projects/${pr.id}/activity`),
      await b.get('activity', { query: { resourceType: 'project', resourceId: pr.id } }),
      await b.get('comments/mention-candidates', {
        query: { resourceType: 'project', resourceId: pr.id },
      }),
    ]) {
      await expectNotFound(res);
    }
    const after = (await as('owner').get<Comment>(`comments/${c.id}`)).body;
    expect(after).toMatchObject({ version: 1, deletedAt: null });
  });

  it('row-level security hides the comment tables from another tenant context', async () => {
    const pr = await project();
    await post(as('owner'), pr.id);
    const seen = await withTenant(
      h.fx.orgB.id,
      h.fx.orgB.users.owner.id,
      async (tx) => ({
        comments: await tx.comment.count(),
        revisions: await tx.commentRevision.count(),
        mentions: await tx.commentMention.count(),
      }),
      { db: h.db },
    );
    expect(seen).toEqual({ comments: 0, revisions: 0, mentions: 0 });
  });

  it('realtime: only readers of the resource may join its room', async () => {
    const hidden = await project({ visibility: 'members' });
    const authorizers = h.app.get(ResourceAuthorizers);
    expect(authorizers.types()).toEqual(expect.arrayContaining(['project', 'deliverable']));
    const ctx = async (role: Role, org = h.fx.orgA, resourceId = hidden.id) => {
      const actor = await h.actor(org.id, org.users[role]);
      return {
        userId: actor.userId,
        organizationId: actor.organizationId,
        membershipId: actor.membershipId,
        principal: actor.principal,
        type: 'project',
        resourceId,
      };
    };
    const authorize = authorizers.get('project')!;
    expect(await authorize(await ctx('project_manager'))).toBe(true);
    expect(await authorize(await ctx('employee'))).toBe(false);
    expect(await authorize(await ctx('owner', h.fx.orgB))).toBe(false);
    expect(await authorize(await ctx('owner', h.fx.orgA, uuid0))).toBe(false);
  });
});

describe('edit, delete and history', () => {
  it('only the author edits; every edit keeps the previous body; stale versions are refused', async () => {
    const pr = await project({ visibility: 'org' });
    const c = await post(as('employee'), pr.id, say('v1'));
    await expectErr(
      await as('owner').patch(`comments/${c.id}`, { body: say('hijack') }),
      403,
      'FORBIDDEN',
    );
    const edited = await as('employee').patch<Comment>(`comments/${c.id}`, {
      body: say('v2'),
      expectedVersion: 1,
    });
    expect(edited.status, edited.text).toBe(200);
    expect(edited.body).toMatchObject({ version: 2, text: 'v2' });
    expect(edited.body.editedAt).toBeTruthy();
    await expectErr(
      await as('employee').patch(`comments/${c.id}`, { body: say('late'), expectedVersion: 1 }),
      409,
      'STALE_VERSION',
    );
    const v3 = await as('employee').patch<Comment>(`comments/${c.id}`, { body: say('v3') });
    expect(v3.body.version).toBe(3);
    const history = (
      await as('employee').get<{ revision: number; body: Doc }[]>(`comments/${c.id}/history`)
    ).body;
    expect(history.map((r) => r.revision)).toEqual([1, 2]);
    expect(JSON.stringify(history[0]?.body)).toContain('v1');
    expect(JSON.stringify(history[1]?.body)).toContain('v2');
    expect((await as('owner').get(`comments/${c.id}/history`)).status).toBe(200);
    await expectErr(await as('executive').get(`comments/${c.id}/history`), 403, 'FORBIDDEN');
    expect((await audit(A(), 'comment.update')).filter((r) => r.resourceId === c.id)).toHaveLength(
      2,
    );
  });

  it('concurrent edits: exactly one wins, the others get a 409', async () => {
    const pr = await project({ visibility: 'org' });
    const c = await post(as('employee'), pr.id, say('start'));
    const results = await Promise.all(
      ['a', 'b', 'c'].map((s) =>
        as('employee').patch(`comments/${c.id}`, { body: say(s), expectedVersion: 1 }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    const history = (await as('employee').get<unknown[]>(`comments/${c.id}/history`)).body;
    expect(history).toHaveLength(1);
  });

  it('the author or a moderator deletes; the text disappears but stays in the history', async () => {
    const pr = await project({ visibility: 'org' });
    const mine = await post(as('employee'), pr.id, say('oops'));
    const other = await post(as('owner'), pr.id, say('keep'));
    await expectErr(await as('employee').delete(`comments/${other.id}`), 403, 'FORBIDDEN');
    expect((await as('employee').delete(`comments/${mine.id}`)).status).toBe(204);
    await expectErr(await as('employee').delete(`comments/${mine.id}`), 409, 'COMMENT_DELETED');
    await expectErr(
      await as('employee').patch(`comments/${mine.id}`, { body: say('back') }),
      409,
      'COMMENT_DELETED',
    );
    const gone = (await as('executive').get<Comment>(`comments/${mine.id}`)).body;
    expect(gone).toMatchObject({
      body: null,
      text: null,
      mentions: [],
      capabilities: { edit: false, delete: false },
    });
    expect(gone.deletedAt).toBeTruthy();
    const history = (await as('owner').get<{ body: Doc }[]>(`comments/${mine.id}/history`)).body;
    expect(JSON.stringify(history[0]?.body)).toContain('oops');
    const theirs = await post(as('employee'), pr.id, say('rude'));
    expect((await as('owner').delete(`comments/${theirs.id}`)).status).toBe(204);
    expect((await audit(A(), 'comment.delete')).length).toBeGreaterThanOrEqual(2);
    const row = await withSystem((tx) => tx.comment.findUniqueOrThrow({ where: { id: mine.id } }), {
      db: h.systemDb,
      context: { orgId: A() },
    });
    expect(row.bodyText).toBe('');
    const list = (
      await as('owner').get<Page<Thread>>('comments', {
        query: { resourceType: 'project', resourceId: pr.id },
      })
    ).body;
    expect(list.items.find((i) => i.id === mine.id)?.deletedAt).toBeTruthy();
  });

  it('the application role can neither hard-delete comments nor rewrite history', async () => {
    const pr = await project();
    const c = await post(as('owner'), pr.id);
    const run = (sql: string) =>
      withTenant(A(), uid('owner'), (tx) => tx.$executeRawUnsafe(sql), { db: h.db });
    await expect(run(`DELETE FROM comments WHERE id = '${c.id}'`)).rejects.toThrow();
    await expect(
      run(`UPDATE comments SET author_user_id = author_user_id WHERE id = '${c.id}'`),
    ).rejects.toThrow();
    await expect(run('UPDATE comment_revisions SET revision = 9')).rejects.toThrow();
    await expect(run('DELETE FROM comment_mentions')).rejects.toThrow();
  });

  it('an archived project is read-only for comments', async () => {
    const pr = await project({ visibility: 'org' });
    const c = await post(as('employee'), pr.id, say('before'));
    expect((await moveProject(as('owner'), pr.id, 'archived')).status).toBe(200);
    await expectErr(
      await as('employee').post('comments', {
        resourceType: 'project',
        resourceId: pr.id,
        body: say('x'),
      }),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(
      await as('employee').patch(`comments/${c.id}`, { body: say('x') }),
      409,
      'PROJECT_ARCHIVED',
    );
    await expectErr(await as('employee').delete(`comments/${c.id}`), 409, 'PROJECT_ARCHIVED');
    const got = (await as('employee').get<Comment>(`comments/${c.id}`)).body;
    expect(got.capabilities).toEqual({ edit: false, delete: false });
    const list = await as('employee').get<Page<Thread>>('comments', {
      query: { resourceType: 'project', resourceId: pr.id },
    });
    expect(list.body.items).toHaveLength(1);
  });
});

describe('mentions', () => {
  it('notifies only active members who can read the resource, never the author, never other organizations', async () => {
    const hidden = await project({
      members: [{ membershipId: h.fx.orgA.memberships.executive.id, role: 'viewer' }],
    });
    const t0 = await h.freshOrg();
    const sus = await h.factories.user({ issuer: h.issuer.issuer, displayName: 'Sus' });
    const m = await h.factories.membership(A(), sus.id, { status: 'suspended' });
    await h.factories.grantRole(A(), m.id, 'owner', { type: 'organization' });
    const since = new Date(Date.now() - 1000);
    const c = await post(
      as('owner'),
      hidden.id,
      doc(
        p(
          mention(uid('project_manager'), 'PM'),
          mention(uid('executive'), 'Exec'),
          mention(uid('employee'), 'Emp'),
          mention(uid('owner'), 'Me'),
          mention(h.fx.orgB.users.owner.id, 'Other org'),
          mention(t0.owner.user.id, 'Other org 2'),
          mention(sus.id, 'Suspended'),
          mention(uuid0, 'Nobody'),
        ),
      ),
    );
    const events = await notifyEvents(A(), since, hidden.id);
    expect(recipientsOf(events).sort()).toEqual([uid('project_manager'), uid('executive')].sort());
    const payload = events[0]?.payload as {
      eventType: string;
      link: string;
      resource: { type: string; id: string };
      title: { en: string; ar: string };
    };
    expect(payload).toMatchObject({
      eventType: 'comment.mention',
      link: `/projects/${hidden.id}`,
      resource: { type: 'project', id: hidden.id },
    });
    expect(payload.title.ar).toBeTruthy();
    expect([...c.mentions].sort()).toEqual([uid('project_manager'), uid('executive')].sort());
    const summary = (await audit(A(), 'comment.create')).find((r) => r.resourceId === c.id)
      ?.summary as { mentions: number; notified: number };
    expect(summary).toMatchObject({ mentions: 8, notified: 2 });
    expect(await notifyEvents(h.fx.orgB.id, since, hidden.id)).toEqual([]);
  });

  it('an edit notifies only NEW mentions, and nobody is notified twice', async () => {
    const pr = await project({ visibility: 'org' });
    const since = new Date(Date.now() - 1000);
    const c = await post(as('owner'), pr.id, doc(p(mention(uid('employee'), 'E'))));
    expect(recipientsOf(await notifyEvents(A(), since, pr.id))).toEqual([uid('employee')]);
    const edit = (...ids: string[]) =>
      as('owner').patch<Comment>(`comments/${c.id}`, {
        body: doc(p(t('x'), ...ids.map((i) => mention(i)))),
      });
    expect((await edit(uid('employee'))).status).toBe(200);
    expect(recipientsOf(await notifyEvents(A(), since, pr.id))).toEqual([uid('employee')]);
    expect((await edit(uid('employee'), uid('executive'))).status).toBe(200);
    expect(recipientsOf(await notifyEvents(A(), since, pr.id)).sort()).toEqual(
      [uid('employee'), uid('executive')].sort(),
    );
    expect((await edit(uid('employee'), uid('executive'))).status).toBe(200);
    expect(recipientsOf(await notifyEvents(A(), since, pr.id))).toHaveLength(2);
  });

  it('eligibility is checked at mention time: a member without access gets nothing, until they gain it', async () => {
    const pr = await project({ visibility: 'members' });
    const since = new Date(Date.now() - 1000);
    await post(as('owner'), pr.id, doc(p(mention(uid('employee')))));
    expect(await notifyEvents(A(), since, pr.id)).toEqual([]);
    const add = await as('owner').post(`projects/${pr.id}/members`, {
      membershipId: h.fx.orgA.memberships.employee.id,
      role: 'viewer',
    });
    expect(add.status, add.text).toBe(201);
    await post(as('owner'), pr.id, doc(p(mention(uid('employee')))));
    expect(recipientsOf(await notifyEvents(A(), since, pr.id))).toEqual([uid('employee')]);
  });

  it('mention candidates are readers of the resource only, filtered by q', async () => {
    const hidden = await project({
      members: [{ membershipId: h.fx.orgA.memberships.executive.id, role: 'viewer' }],
    });
    const q = (query: Record<string, string>) =>
      as('owner').get<{ userId: string; displayName: string }[]>('comments/mention-candidates', {
        query: { resourceType: 'project', resourceId: hidden.id, ...query },
      });
    const all = (await q({})).body.map((c) => c.userId);
    expect(all).toContain(uid('project_manager'));
    expect(all).toContain(uid('executive'));
    expect(all).not.toContain(uid('employee'));
    expect(all).not.toContain(h.fx.orgB.users.owner.id);
    const exec = h.fx.orgA.users.executive.displayName;
    expect((await q({ q: exec.slice(0, 4) })).body.map((c) => c.userId)).toContain(
      uid('executive'),
    );
    expect((await q({ q: 'zzzz-no-such-person' })).body).toEqual([]);
  });
});

describe('deliverables', () => {
  it('plug into the same API, inherit the project access rules and appear in the feeds', async () => {
    const pr = await project({ visibility: 'members' });
    const d = await as('owner').post<{ id: string }>(`projects/${pr.id}/deliverables`, {
      name: 'Brand book',
    });
    expect(d.status, d.text).toBe(201);
    const c = await post(as('owner'), d.body.id, say('looks good'), {}, 'deliverable');
    expect(c).toMatchObject({ resourceType: 'deliverable', resourceId: d.body.id });
    await expectNotFound(
      await as('employee').get('comments', {
        query: { resourceType: 'deliverable', resourceId: d.body.id },
      }),
    );
    await expectNotFound(
      await as('owner', h.fx.orgB).get('comments', {
        query: { resourceType: 'deliverable', resourceId: d.body.id },
      }),
    );
    await expectNotFound(
      await as('owner').get('comments', {
        query: { resourceType: 'project', resourceId: d.body.id },
      }),
    );
    const feed = (
      await as('owner').get<Page<Activity>>('activity', {
        query: { resourceType: 'deliverable', resourceId: d.body.id },
      })
    ).body;
    expect(feed.items.map((i) => i.operation)).toEqual(['comment.create']);
    const projectFeed = (await as('owner').get<Page<Activity>>(`projects/${pr.id}/activity`)).body
      .items;
    expect(projectFeed.map((i) => i.operation)).toEqual(
      expect.arrayContaining(['comment.create', 'project.deliverable.create', 'project.create']),
    );
  });
});

describe('activity feed', () => {
  it('lists project and comment events newest first, paginates, names the actor, shows no text', async () => {
    const pr = await project({ visibility: 'org' });
    await post(as('employee'), pr.id, say('a'));
    const c2 = await post(as('owner'), pr.id, say('b'));
    await as('owner').patch(`comments/${c2.id}`, { body: say('zebra-edited') });
    await as('employee').delete(`comments/${c2.id}`);
    await as('owner').delete(`comments/${c2.id}`);
    const exec = as('executive');
    const all = (
      await exec.get<Page<Activity>>(`projects/${pr.id}/activity`, { query: { limit: 100 } })
    ).body;
    expect(all.items.map((i) => i.operation)).toEqual([
      'comment.delete',
      'comment.update',
      'comment.create',
      'comment.create',
      'project.create',
    ]);
    expect(all.items[0]?.actor).toMatchObject({ userId: uid('owner') });
    expect(all.items[0]?.actor?.displayName).toBeTruthy();
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 6; i += 1) {
      const page = (
        await exec.get<Page<Activity>>(`projects/${pr.id}/activity`, {
          query: { limit: 2, ...(cursor ? { cursor } : {}) },
        })
      ).body;
      seen.push(...page.items.map((x) => x.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(all.items.map((i) => i.id));
    expect(JSON.stringify(all)).not.toContain('zebra');
  });

  it("never mixes in another project's events", async () => {
    const one = await project({ visibility: 'org' });
    const two = await project({ visibility: 'org' });
    await post(as('owner'), two.id, say('elsewhere'));
    const feed = (
      await as('owner').get<Page<Activity>>(`projects/${one.id}/activity`, {
        query: { limit: 100 },
      })
    ).body;
    expect(feed.items.map((i) => i.operation)).toEqual(['project.create']);
    const resourceFeed = (
      await as('owner').get<Page<Activity>>('activity', {
        query: { resourceType: 'project', resourceId: one.id },
      })
    ).body;
    expect(resourceFeed.items.every((i) => i.resourceId === one.id)).toBe(true);
  });
});
