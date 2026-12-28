import 'reflect-metadata';
import { withSystem } from '@plan/database';
import { crossTenantMatrix, expectForbidden, expectUnauthorized } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { PlanIdeaDto } from './ideas.service.js';
import type { PlanPostDto, PlanPostPage } from './posts.service.js';

// The monthly content plan against the real module stack and PostgreSQL.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, audit, outbox } = k;
const mm = () => as('marketing_manager');
const POSTS = 'content-plan/posts';
const IDEAS = 'content-plan/ideas';
let seq = 0;
const tag = () => `T${Date.now()}${++seq}`;

const mk = async (over: Record<string, unknown> = {}): Promise<PlanPostDto> => {
  const res = await mm().post<PlanPostDto>(POSTS, {
    plannedDate: '2031-05-10',
    heading: 'Launch',
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
};
const patch = async (p: PlanPostDto, body: Record<string, unknown>) => {
  const res = await mm().patch<PlanPostDto>(`${POSTS}/${p.id}`, {
    expectedVersion: p.version,
    ...body,
  });
  expect(res.status, res.text).toBe(200);
  return res.body;
};
const list = async (query: string, who = 'marketing_manager') => {
  const res = await as(who).get<PlanPostPage>(`${POSTS}?${query}`);
  expect(res.status, res.text).toBe(200);
  return res.body;
};
/** A project the marketing manager is a member of. */
const mine = () =>
  mkProject({
    members: [{ membershipId: h.fx.orgA.memberships.marketing_manager.id, role: 'contributor' }],
  });

const ROUTES: [string, string][] = [
  ['GET', POSTS],
  ['POST', POSTS],
  ['GET', `${POSTS}/${uuid0}`],
  ['PATCH', `${POSTS}/${uuid0}`],
  ['POST', `${POSTS}/${uuid0}/archive`],
  ['POST', `${POSTS}/${uuid0}/restore`],
  ['GET', IDEAS],
  ['POST', IDEAS],
  ['PATCH', `${IDEAS}/${uuid0}`],
  ['POST', `${IDEAS}/${uuid0}/archive`],
  ['POST', `${IDEAS}/${uuid0}/convert`],
];

describe('access', () => {
  it.each(ROUTES)('%s /%s without a token is 401', async (method, path) => {
    expectUnauthorized(
      await h.api
        .anonymous(h.fx.orgA.id)
        .request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });
  it('malformed ids are 400, unknown ids 404', async () => {
    await expectErr(await mm().get(`${POSTS}/nope`), 400, 'INVALID_ID');
    await expectErr(await mm().get(`${POSTS}/${uuid0}`), 404, 'NOT_FOUND');
    await expectErr(
      await mm().patch(`${IDEAS}/${uuid0}`, { expectedVersion: 1, title: 'x' }),
      404,
      'NOT_FOUND',
    );
  });
  it('an employee sees nothing; an executive reads only; a creator writes', async () => {
    const p = await mk();
    expectForbidden(await as('employee').get(POSTS));
    expectForbidden(await as('employee').get(`${POSTS}/${p.id}`));
    expect((await list('month=2031-05', 'executive')).canWrite).toBe(false);
    const body = { plannedDate: '2031-05-10', heading: 'x' };
    expectForbidden(await as('executive').post(POSTS, body));
    expectForbidden(
      await as('executive').patch(`${POSTS}/${p.id}`, { expectedVersion: 1, heading: 'x' }),
    );
    expectForbidden(await as('executive').post(`${POSTS}/${p.id}/archive`, { expectedVersion: 1 }));
    expect((await as('creator_designer').post(POSTS, body)).status).toBe(201);
  });
});

describe('posts', () => {
  it('starts as an idea with every platform pending, audited and announced', async () => {
    const p = await mk({ channels: [{ channel: 'x' }, { channel: 'instagram', caption: 'Own' }] });
    expect(p).toMatchObject({
      version: 1,
      status: 'idea',
      plannedDate: '2031-05-10',
      plannedTime: null,
      late: false,
      views: 0,
    });
    expect(p.channels.map((c) => [c.channel, c.state, c.caption])).toEqual([
      ['instagram', 'pending', 'Own'],
      ['x', 'pending', null],
    ]);
    const rows = await audit(h.fx.orgA.id, 'content_plan.post_create');
    expect(rows.some((a) => a.resourceId === p.id)).toBe(true);
    const events = await outbox(h.fx.orgA.id, 'content_plan.post_created');
    expect(events.some((e) => e.resourceId === p.id)).toBe(true);
  });

  it('is published only when every platform is, and keeps links and numbers when a mark is removed', async () => {
    let p = await mk({
      status: 'scheduled',
      channels: [{ channel: 'x' }, { channel: 'facebook' }],
    });
    p = await patch(p, {
      channels: [
        {
          channel: 'x',
          state: 'published',
          url: 'https://x.example/1',
          views: 10,
          engagement: 2,
        },
        { channel: 'facebook' },
      ],
    });
    expect(p.status).toBe('scheduled');
    p = await patch(p, {
      channels: [{ channel: 'x' }, { channel: 'facebook', state: 'published', views: 5 }],
    });
    expect(p).toMatchObject({ status: 'published', views: 15, engagement: 2 });
    expect(p.channels.every((c) => c.publishedAt)).toBe(true);
    p = await patch(p, { channels: [{ channel: 'x', state: 'pending' }, { channel: 'facebook' }] });
    expect(p.status).toBe('scheduled');
    expect(p.channels.find((c) => c.channel === 'x')).toMatchObject({
      state: 'pending',
      publishedAt: null,
      url: 'https://x.example/1',
      views: 10,
    });
  });

  it('a status set by hand marks the platforms; editing other fields leaves the marks alone', async () => {
    let p = await mk({
      status: 'published',
      channels: [{ channel: 'x' }, { channel: 'telegram' }],
    });
    expect(p.channels.every((c) => c.state === 'published')).toBe(true);
    p = await patch(p, { notes: 'n', rating: 5 });
    expect(p).toMatchObject({ status: 'published', rating: 5 });
    p = await patch(p, { status: 'failed' });
    expect(p.channels.every((c) => c.state === 'published')).toBe(true);
    p = await patch(p, { status: 'ready' });
    expect(p.channels.every((c) => c.state === 'pending')).toBe(true);
  });

  it('refuses a published post without a platform and a finished post without a heading', async () => {
    const send = (b: object) => mm().post(POSTS, { plannedDate: '2031-05-10', ...b });
    await expectErr(await send({ heading: 'x', status: 'published' }), 422, 'CHANNEL_REQUIRED');
    await expectErr(await send({ status: 'ready', heading: '  ' }), 422, 'HEADING_REQUIRED');
    expect((await send({ heading: '' })).status).toBe(201);
  });

  it('a stale version changes nothing, and of two saves at once one wins', async () => {
    const p = await mk();
    await patch(p, { heading: 'New' });
    await expectErr(
      await mm().patch(`${POSTS}/${p.id}`, { expectedVersion: 1, heading: 'Old' }),
      409,
      'STALE_VERSION',
    );
    const both = await Promise.all(
      ['A', 'B'].map((heading) =>
        mm().patch<PlanPostDto>(`${POSTS}/${p.id}`, { expectedVersion: 2, heading }),
      ),
    );
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('deletes and brings back', async () => {
    const q = tag();
    const p = await mk({ heading: q });
    const gone = await mm().post<PlanPostDto>(`${POSTS}/${p.id}/archive`, { expectedVersion: 1 });
    expect(gone.status, gone.text).toBe(200);
    expect(await list(`q=${q}`)).toMatchObject({ total: 0, summary: { posts: 0 } });
    await expectErr(await mm().get(`${POSTS}/${p.id}`), 404, 'NOT_FOUND');
    await expectErr(
      await mm().post(`${POSTS}/${p.id}/archive`, { expectedVersion: 2 }),
      404,
      'NOT_FOUND',
    );
    const back = await mm().post(`${POSTS}/${p.id}/restore`, { expectedVersion: 2 });
    expect(back.status).toBe(200);
    expect((await list(`q=${q}`)).total).toBe(1);
  });

  it('the owner of a post is an active member', async () => {
    const res = await mm().post(POSTS, {
      plannedDate: '2031-05-10',
      heading: 'x',
      ownerMembershipId: h.fx.orgB.memberships.owner.id,
    });
    await expectErr(res, 422, 'REFERENCE_INVALID');
  });

  it.each([
    { designUrl: 'javascript:alert(1)' },
    { plannedDate: '2031-02-30' },
    { plannedTime: '25:00' },
    { channels: [{ channel: 'x' }, { channel: 'x' }] },
    { heading: 'x'.repeat(301) },
    { rating: 9 },
    { organizationId: uuid0 },
  ])('refuses %j', async (bad) => {
    const res = await mm().post(POSTS, { plannedDate: '2031-05-10', heading: 'x', ...bad });
    await expectErr(res, 422, 'VALIDATION_FAILED');
  });

  it('keeps emoji, markup and right-to-left text as typed, and drops what cannot be stored', async () => {
    const caption = '😀 <script>alert(1)</script> خصم ٥٠٪\n{{x}} \\ " \' %_';
    const p = await mk({ caption: `${caption}\0`, notes: 'a\ud83d' });
    expect(p.caption).toBe(caption);
    expect(p.notes).toBe('a');
  });
});

describe('list', () => {
  it('a month holds its first and last day only', async () => {
    const q = tag();
    for (const d of ['2030-11-30', '2030-12-01', '2030-12-31', '2031-01-01'])
      await mk({ heading: q, plannedDate: d });
    const page = await list(`month=2030-12&q=${q}`);
    expect(page.items.map((i) => i.plannedDate)).toEqual(['2030-12-01', '2030-12-31']);
  });

  it('filters, sums and sorts', async () => {
    const q = tag();
    const a = await mk({
      heading: q,
      type: 'reel',
      status: 'published',
      channels: [{ channel: 'x', views: 5 }],
    });
    const b = await mk({
      caption: q,
      channels: [
        { channel: 'x', views: 7 },
        { channel: 'tiktok', views: 1 },
      ],
    });
    await patch(a, { rating: 2 });
    await patch(b, { rating: 4 });
    const ids = async (f: string) => (await list(`q=${q}&${f}`)).items.map((i) => i.id);
    expect(await ids('type=reel')).toEqual([a.id]);
    expect(await ids('status=idea')).toEqual([b.id]);
    expect(await ids('channel=tiktok')).toEqual([b.id]);
    expect(await ids('sort=views')).toEqual([b.id, a.id]);
    expect(await ids('sort=rating')).toEqual([b.id, a.id]);
    const page = await list(`q=${q}&pageSize=1&page=2`);
    expect(page).toMatchObject({ total: 2, summary: { posts: 2, published: 1, views: 13 } });
    expect(page.items).toHaveLength(1);
  });

  it('search takes % and _ literally', async () => {
    const q = tag();
    await mk({ heading: `${q} 50%` });
    expect((await list(`q=${encodeURIComponent('50%')}`)).total).toBeGreaterThan(0);
    expect((await list(`q=${encodeURIComponent(`${q}_50`)}`)).total).toBe(0);
    await mk({ heading: `${q} a_b \\ c` });
    expect((await list(`q=${encodeURIComponent(`${q} a_b \\ c`)}`)).total).toBe(1);
  });

  it('late posts are the unpublished ones whose time has passed', async () => {
    const q = tag();
    const late = await mk({ heading: q, plannedDate: '2020-01-01', status: 'scheduled' });
    await mk({
      heading: q,
      plannedDate: '2020-01-01',
      status: 'published',
      channels: [{ channel: 'x' }],
    });
    await mk({ heading: q, plannedDate: '2099-01-01' });
    const page = await list(`q=${q}&late=true`);
    expect(page.items.map((i) => i.id)).toEqual([late.id]);
    expect(page.items[0]!.late).toBe(true);
    expect((await list(`q=${q}`)).summary.late).toBe(1);
  });
});

describe('projects', () => {
  it('separates the company plan from the plan of a project', async () => {
    const q = tag();
    const project = await mine();
    const c = await mk({ heading: q });
    const p = await mk({ heading: q, projectId: project.id });
    expect(p.projectName).toBe('Planning project');
    const ids = async (s: string) => (await list(`q=${q}&scope=${s}`)).items.map((i) => i.id);
    expect(await ids('company')).toEqual([c.id]);
    expect(await ids(project.id)).toEqual([p.id]);
    expect((await ids('all')).sort()).toEqual([c.id, p.id].sort());
  });

  it('a project somebody cannot read does not exist for them, in lists and totals too', async () => {
    const q = tag();
    const hidden = await mkProject();
    const made = await as('owner').post<PlanPostDto>(POSTS, {
      plannedDate: '2020-01-01',
      heading: q,
      projectId: hidden.id,
    });
    expect(made.status, made.text).toBe(201);
    expect(await list(`q=${q}`)).toMatchObject({ total: 0, summary: { posts: 0, late: 0 } });
    const path = `${POSTS}/${made.body.id}`;
    await expectErr(await mm().get(path), 404, 'NOT_FOUND');
    await expectErr(await mm().patch(path, { expectedVersion: 1, notes: 'x' }), 404, 'NOT_FOUND');
    await expectErr(await mm().get(`${POSTS}?scope=${hidden.id}`), 404, 'NOT_FOUND');
    const own = await mk();
    await expectErr(
      await mm().patch(`${POSTS}/${own.id}`, { expectedVersion: 1, projectId: hidden.id }),
      404,
      'NOT_FOUND',
    );
  });

  it('a deleted project takes its posts out of the plan', async () => {
    const q = tag();
    const project = await mine();
    await mk({ heading: q, projectId: project.id });
    await withSystem(
      (tx) =>
        tx.$executeRaw`UPDATE "projects" SET "deleted_at" = now(), "status" = 'archived', "archived_at" = now() WHERE "id" = ${project.id}::uuid`,
      { db: h.systemDb, context: { orgId: h.fx.orgA.id } },
    );
    expect((await list(`q=${q}`)).total).toBe(0);
  });
});

describe('idea bank', () => {
  const mkIdea = async (over: object = {}) => {
    const res = await mm().post<PlanIdeaDto>(IDEAS, { title: tag(), ...over });
    expect(res.status, res.text).toBe(201);
    return res.body;
  };

  it('an idea becomes one post, even when asked twice at once', async () => {
    const idea = await mkIdea({ details: 'Text', channels: ['x', 'instagram'], product: 'Course' });
    const convert = () =>
      mm().post<PlanPostDto>(`${IDEAS}/${idea.id}/convert`, {
        expectedVersion: 1,
        plannedDate: '2031-06-01',
      });
    const both = await Promise.all([convert(), convert()]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const post = both.find((r) => r.status === 201)!.body;
    expect(post).toMatchObject({
      heading: idea.title,
      caption: 'Text',
      product: 'Course',
      status: 'idea',
    });
    expect(post.channels.map((c) => c.channel)).toEqual(['instagram', 'x']);
    expect((await list(`q=${idea.title}`)).total).toBe(1);
    await expectErr(await convert(), 409, 'IDEA_NOT_OPEN');
    const used = await mm().get<{ items: PlanIdeaDto[] }>(`${IDEAS}?status=converted`);
    expect(used.body.items.find((i) => i.id === idea.id)?.postId).toBe(post.id);
  });

  it('edits with the current version only, and archives', async () => {
    const idea = await mkIdea();
    const path = `${IDEAS}/${idea.id}`;
    const edited = await mm().patch(path, { expectedVersion: 1, details: 'More' });
    expect(edited.status, edited.text).toBe(200);
    await expectErr(
      await mm().patch(path, { expectedVersion: 1, title: 'x' }),
      409,
      'STALE_VERSION',
    );
    expect((await mm().post(`${path}/archive`, { expectedVersion: 2 })).status).toBe(200);
    await expectErr(
      await mm().patch(path, { expectedVersion: 3, title: 'x' }),
      409,
      'IDEA_NOT_OPEN',
    );
  });

  it('follows the permissions of the plan', async () => {
    expectForbidden(await as('employee').get(IDEAS));
    expectForbidden(await as('executive').post(IDEAS, { title: 'x' }));
    const hidden = await mkProject();
    await expectErr(await mm().post(IDEAS, { title: 'x', projectId: hidden.id }), 404, 'NOT_FOUND');
  });
});

describe('cross-tenant isolation', () => {
  it('organization A can neither see nor change the plan of organization B', async () => {
    const orgB = h.fx.orgB;
    const b = h.api.as(orgB.users.owner, orgB.id);
    const post = await b.post<PlanPostDto>(POSTS, { plannedDate: '2031-05-10', heading: 'B' });
    const idea = await b.post<PlanIdeaDto>(IDEAS, { title: 'B' });
    expect([post.status, idea.status]).toEqual([201, 201]);
    const v = { expectedVersion: 1 };
    const r = (name: string, path: string, method = 'GET', body?: object) => ({
      name,
      orgId: orgB.id,
      path,
      method,
      ...(body ? { body } : {}),
    });
    const resources = [
      r('post', `${POSTS}/${post.body.id}`),
      r('post update', `${POSTS}/${post.body.id}`, 'PATCH', { ...v, heading: 'x' }),
      r('post archive', `${POSTS}/${post.body.id}/archive`, 'POST', v),
      r('idea update', `${IDEAS}/${idea.body.id}`, 'PATCH', { ...v, title: 'x' }),
      r('idea convert', `${IDEAS}/${idea.body.id}/convert`, 'POST', {
        ...v,
        plannedDate: '2031-05-10',
      }),
    ];
    const owners = [{ name: 'ownerA', user: h.fx.orgA.users.owner, orgId: h.fx.orgA.id }];
    let n = 0;
    for (const c of crossTenantMatrix(resources as never, owners)) {
      await c.check(h.api);
      n++;
    }
    expect(n).toBe(resources.length * 2);

    // Lists and creation carry no id: own header shows only own rows, a foreign one is refused.
    const a = h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
    for (const [path, id] of [
      [POSTS, post.body.id],
      [IDEAS, idea.body.id],
    ] as const) {
      const own = await a.get(path);
      expect(own.status, own.text).toBe(200);
      expect(own.text).not.toContain(id);
      const foreign = h.api.as(h.fx.orgA.users.owner, orgB.id);
      expectForbidden(await foreign.get(path));
      expectForbidden(
        await foreign.post(path, { plannedDate: '2031-05-10', heading: 'x', title: 'x' }),
      );
    }
  });
});
