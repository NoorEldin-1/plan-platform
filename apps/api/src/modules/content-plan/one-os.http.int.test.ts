import 'reflect-metadata';
import { withSystem, withTenant } from '@plan/database';
import { expectForbidden, expectNotFound, expectUnauthorized } from '@plan/testing';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { ToolRunner } from '../agent-tools/tool-runner.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import { OneOsRunner } from './one-os.runner.js';
import type { OneOsSendResult, OneOsStatusDto } from './one-os.service.js';
import type { PlanPostDto } from './posts.service.js';

// The link to One OS, end to end against the real module stack, PostgreSQL and a stand-in for One OS.

interface RemotePost {
  id: string;
  external_id: string;
  status: string;
  [key: string]: unknown;
}
interface Mock {
  url: string;
  space(id: string): {
    mode: string;
    posts: Map<string, RemotePost>;
    calls: { method: string; path: string; body: Record<string, unknown> }[];
  };
  set(workspace: string, externalId: string, change: object): RemotePost;
  close(): Promise<void>;
}

let h: OrgAccessHarness;
let mock: Mock;
const saved = { ...process.env };
const ENV = ['ONE_OS_API_URL', 'SOCIAL_TOKEN_ENCRYPTION_KEYS'] as const;
beforeAll(async () => {
  const file = new URL('../../../../../scripts/one-os-mock.mjs', import.meta.url).href;
  const { startOneOsMock } = (await import(file)) as { startOneOsMock: () => Promise<Mock> };
  mock = await startOneOsMock();
  process.env.ONE_OS_API_URL = mock.url;
  process.env.SOCIAL_TOKEN_ENCRYPTION_KEYS = `t1:${randomBytes(32).toString('base64')}`;
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
  await mock?.close();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const { as, expectErr, audit, mkProject } = makeKit(() => h);
const mm = () => as('marketing_manager');
const LINK = 'content-plan/one-os';
const POSTS = 'content-plan/posts';
const KEY = 'sk_test_main_abcd1234';
const main = () => mock.space('main');
const connect = async (apiKey = KEY) => {
  const res = await as('owner').put<OneOsStatusDto>(LINK, { apiKey });
  expect(res.status, res.text).toBe(200);
  return res.body;
};
const mk = async (over: Record<string, unknown> = {}): Promise<PlanPostDto> => {
  const res = await mm().post<PlanPostDto>(POSTS, {
    plannedDate: '2034-05-10',
    plannedTime: '18:30',
    heading: 'Launch',
    caption: 'Hello',
    status: 'ready',
    channels: [{ channel: 'instagram' }, { channel: 'x', caption: 'Short' }],
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body;
};
const send = async (...postIds: string[]): Promise<OneOsSendResult[]> => {
  const res = await mm().post<{ results: OneOsSendResult[] }>(`${LINK}/send`, { postIds });
  expect(res.status, res.text).toBe(200);
  return res.body.results;
};
const read = async (id: string) => (await mm().get<PlanPostDto>(`${POSTS}/${id}`)).body;
const patch = async (id: string, body: Record<string, unknown>) => {
  const { version } = await read(id);
  const res = await mm().patch<PlanPostDto>(`${POSTS}/${id}`, {
    expectedVersion: version,
    ...body,
  });
  expect(res.status, res.text).toBe(200);
  return res.body;
};
/** Lets every connected organization be read now, whatever its clock says. */
const sync = () => h.app.get(OneOsRunner).tick(new Date(Date.now() + 3_600_000));
const due = () =>
  withTenant(
    h.fx.orgA.id,
    h.fx.orgA.users.owner.id,
    (tx) => tx.oneOsConnection.updateMany({ data: { nextSyncAt: new Date(0) } }),
    { db: h.db },
  );
const pull = async () => {
  await due();
  await sync();
};

beforeEach(() => {
  main().mode = 'ok';
});

describe('the connection', () => {
  it('needs a token, and only an admin may change it', async () => {
    for (const [m, p] of [
      ['GET', LINK],
      ['PUT', LINK],
      ['DELETE', LINK],
      ['POST', `${LINK}/send`],
      ['POST', `${POSTS}/${uuid0}/take-back`],
    ] as const)
      expectUnauthorized(await h.api.anonymous(h.fx.orgA.id).request(m, p));
    for (const role of ['marketing_manager', 'creator_designer', 'executive', 'employee']) {
      expectForbidden(await as(role).put(LINK, { apiKey: KEY }));
      expectForbidden(await as(role).delete(LINK));
    }
    expectForbidden(await as('employee').get(LINK));
    expectForbidden(await as('executive').post(`${LINK}/send`, { postIds: [uuid0] }));
  });

  it('is off until a working key is given, and never shows or stores the key in the open', async () => {
    const off = await mm().get<OneOsStatusDto>(LINK);
    expect(off.body).toMatchObject({ available: true, connected: false, canSend: false });
    await expectErr(
      await mm().post(`${LINK}/send`, { postIds: [uuid0] }),
      409,
      'ONE_OS_NOT_CONNECTED',
    );
    await expectErr(
      await as('owner').put(LINK, { apiKey: 'sk_test_main_revoked' }),
      422,
      'ONE_OS_KEY',
    );
    await expectErr(await as('owner').put(LINK, { apiKey: 'two words' }), 422, 'VALIDATION_FAILED');
    main().mode = 'html';
    await expectErr(await as('owner').put(LINK, { apiKey: KEY }), 422, 'ONE_OS_UNAVAILABLE');
    main().mode = 'ok';
    expect((await mm().get<OneOsStatusDto>(LINK)).body.connected).toBe(false);

    const on = await connect();
    expect(on).toMatchObject({ connected: true, workspaceName: 'Workspace main', keyHint: '1234' });
    expect(JSON.stringify(on)).not.toContain(KEY);
    const seen = (await mm().get<OneOsStatusDto>(LINK)).body;
    expect(seen).toMatchObject({ connected: true, keyHint: null, canSend: true, canManage: false });
    expect((await as('executive').get<OneOsStatusDto>(LINK)).body.canSend).toBe(false);
    const row = await withSystem((tx) => tx.oneOsConnection.findFirstOrThrow(), {
      db: h.systemDb,
      context: { orgId: h.fx.orgA.id },
    });
    expect(row.keyCiphertext).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain(KEY);
    const log = await audit(h.fx.orgA.id, 'content_plan.one_os_connect');
    expect(log.length).toBeGreaterThan(0);
    expect(JSON.stringify(log)).not.toContain(KEY);
  });

  it('belongs to one organization', async () => {
    const b = h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id);
    expect((await b.get<OneOsStatusDto>(LINK)).body.connected).toBe(false);
    const p = await mk();
    await expectNotFound(await b.post(`${POSTS}/${p.id}/take-back`, { expectedVersion: 1 }));
  });
});

describe('sending', () => {
  beforeAll(async () => {
    await connect();
  });

  it('hands over the whole post, once, however often it is sent', async () => {
    const p = await mk({ hashtags: '#a', imageBrief: 'A red door' });
    const [r] = await send(p.id);
    expect(r).toMatchObject({ ok: true, code: null });
    expect(r!.post).toMatchObject({ status: 'scheduled', externalChanged: false });
    expect(r!.post!.externalUrl).toMatch(/^https:/);
    const there = () => [...main().posts.values()].filter((x) => x.external_id === p.id);
    expect(there()[0]).toMatchObject({
      title: 'Launch',
      text: 'Hello',
      hashtags: '#a',
      image_description: 'A red door',
      planned_date: '2034-05-10',
      channels: [
        { channel: 'instagram', text: null },
        { channel: 'x', text: 'Short' },
      ],
    });
    await Promise.all([send(p.id), send(p.id)]);
    expect(there()).toHaveLength(1);
  });

  it('tells about changes made after sending, and sends them', async () => {
    const p = await mk();
    await send(p.id);
    expect(await patch(p.id, { notes: 'only for us' })).toMatchObject({ externalChanged: false });
    expect(await patch(p.id, { caption: 'Better' })).toMatchObject({ externalChanged: true });
    const [r] = await send(p.id);
    expect(r!.post).toMatchObject({ externalChanged: false });
    expect([...main().posts.values()].find((x) => x.external_id === p.id)!.text).toBe('Better');
  });

  it('says for each post why it did not go, and sends the others', async () => {
    const idea = await mk({ status: 'idea' });
    const bare = await mk({ channels: [] });
    const past = await mk({ plannedDate: '2020-01-01' });
    const out = await mk({ status: 'published' });
    const good = await mk();
    const res = await send(idea.id, bare.id, past.id, out.id, uuid0, good.id);
    expect(res.map((r) => r.code)).toEqual([
      'NOT_READY',
      'CHANNEL_REQUIRED',
      'DATE_PASSED',
      'ALREADY_PUBLISHED',
      'NOT_FOUND',
      null,
    ]);
    expect(await read(past.id)).toMatchObject({ status: 'ready', externalRef: null });
  });

  it('leaves a post ready when it did not arrive', async () => {
    const [a, b] = [await mk(), await mk()];
    main().mode = 'reject';
    expect(await send(a.id)).toMatchObject([
      { ok: false, code: 'ONE_OS_REJECTED', message: 'The text is too long for X' },
    ]);
    for (const [mode, code] of [
      ['down', 'ONE_OS_UNAVAILABLE'],
      ['html', 'ONE_OS_UNAVAILABLE'],
      ['busy', 'ONE_OS_BUSY'],
    ] as const) {
      main().mode = mode;
      const before = main().calls.length;
      expect((await send(a.id, b.id)).map((r) => r.code)).toEqual([code, code]);
      expect(main().calls.length - before).toBe(1); // it does not keep knocking
    }
    expect(await read(a.id)).toMatchObject({ status: 'ready', externalRef: null, version: 1 });
  });

  it('refuses wrong lists', async () => {
    const id = (await mk()).id;
    for (const postIds of [[], ['x'], [id, id], Array.from({ length: 21 }, () => uuid0)])
      await expectErr(await mm().post(`${LINK}/send`, { postIds }), 422, 'VALIDATION_FAILED');
  });

  it('does not send a post of a project the sender cannot see', async () => {
    const project = await mkProject();
    const res = await as('owner').post<PlanPostDto>(POSTS, {
      plannedDate: '2034-05-10',
      heading: 'Secret',
      status: 'ready',
      projectId: project.id,
      channels: [{ channel: 'x' }],
    });
    expect(res.status, res.text).toBe(201);
    expect((await send(res.body.id))[0]).toMatchObject({ code: 'NOT_FOUND', post: null });
  });
});

describe('what comes back', () => {
  const sent = async (over: Record<string, unknown> = {}) => {
    const p = await mk(over);
    await send(p.id);
    return p.id;
  };

  it('brings status, links, numbers and failures of each platform', async () => {
    const id = await sent();
    mock.set('main', id, {
      status: 'failed',
      channels: [
        {
          channel: 'instagram',
          status: 'published',
          url: 'https://instagram.com/p/1',
          published_at: '2034-05-10T16:31:00Z',
          views: 120,
          engagement: 7,
        },
        { channel: 'x', status: 'failed', error: 'Token expired' },
      ],
    });
    await pull();
    expect(await read(id)).toMatchObject({
      status: 'failed',
      views: 120,
      channels: [
        { state: 'published', url: 'https://instagram.com/p/1', engagement: 7 },
        { state: 'failed', error: 'Token expired' },
      ],
    });
  });

  it('uses up no version when nothing changed', async () => {
    const id = await sent();
    await pull();
    const { version } = await read(id);
    mock.set('main', id, {});
    await pull();
    expect((await read(id)).version).toBe(version);
  });

  it('takes over a new time, but not over changes that were not sent yet', async () => {
    const id = await sent();
    const other = await sent();
    await patch(other, { caption: 'Changed here' });
    for (const x of [id, other]) mock.set('main', x, { scheduled_at: '2034-05-12T09:00:00.000Z' });
    await pull();
    const moved = await read(id);
    expect(moved.plannedDate).toBe('2034-05-12');
    expect(moved.externalChanged).toBe(false);
    expect(await read(other)).toMatchObject({ plannedDate: '2034-05-10', externalChanged: true });
  });

  it('is ready again when it was deleted there', async () => {
    const id = await sent();
    mock.set('main', id, { status: 'deleted' });
    await pull();
    expect(await read(id)).toMatchObject({ status: 'ready', externalRef: null, externalUrl: null });
  });

  it('skips what it does not understand and reads the rest', async () => {
    const [bad, good] = [await sent(), await sent()];
    mock.set('main', bad, { status: 'dancing' });
    mock.set('main', good, { status: 'published', channels: [] });
    await pull();
    expect((await read(good)).status).toBe('published');
    mock.set('main', bad, { status: 'scheduled' });
  });

  it('remembers why reading failed, and recovers', async () => {
    main().mode = 'down';
    await pull();
    expect((await mm().get<OneOsStatusDto>(LINK)).body.problem).toBe('unavailable');
    main().mode = 'ok';
    await pull();
    const s = (await mm().get<OneOsStatusDto>(LINK)).body;
    expect(s.problem).toBeNull();
    expect(s.syncedAt).not.toBeNull();
  });

  it('is read by one instance only, and not before its time', async () => {
    await due();
    const ticks = await Promise.all([1, 2, 3].map(() => h.app.get(OneOsRunner).tick()));
    expect(ticks.reduce((a, b) => a + b, 0)).toBe(1);
    expect(await h.app.get(OneOsRunner).tick()).toBe(0);
  });
});

describe('taking back', () => {
  const back = (id: string, expectedVersion: number) =>
    mm().post<PlanPostDto>(`${POSTS}/${id}/take-back`, { expectedVersion });

  it('removes it there and makes it ready here', async () => {
    const p = await mk();
    await expectErr(await back(p.id, 1), 409, 'NOT_IN_ONE_OS');
    await send(p.id);
    const { version } = await read(p.id);
    await expectErr(await back(p.id, version - 1), 409, 'STALE_VERSION');
    const res = await back(p.id, version);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ status: 'ready', externalRef: null });
    expect([...main().posts.values()].find((x) => x.external_id === p.id)!.status).toBe('deleted');
    expect((await send(p.id))[0]).toMatchObject({ ok: true });
  });

  it('is fine when it is gone there already, not when it is out or One OS is down', async () => {
    const p = await mk();
    await send(p.id);
    main().mode = 'down';
    await expectErr(await back(p.id, (await read(p.id)).version), 422, 'ONE_OS_UNAVAILABLE');
    main().mode = 'ok';
    mock.set('main', p.id, { status: 'published', channels: [] });
    await expectErr(await back(p.id, (await read(p.id)).version), 409, 'ONE_OS_REJECTED');
    await pull();
    await expectErr(await back(p.id, (await read(p.id)).version), 409, 'ALREADY_PUBLISHED');
    const q = await mk();
    await send(q.id);
    mock.set('main', q.id, { status: 'deleted' });
    expect((await back(q.id, (await read(q.id)).version)).body.status).toBe('ready');
  });
});

describe('through Claude', () => {
  const call = async (role: 'marketing_manager' | 'executive', name: string, args = {}) =>
    h.app.get(ToolRunner).run(await h.actor(h.fx.orgA.id, h.fx.orgA.users[role]), name, args, {
      channel: 'mcp',
      clientName: 'test',
    });
  it('looks, sends and takes back with the rights of the person', async () => {
    const p = await mk();
    const args = { postIds: [p.id] };
    expect(await call('marketing_manager', 'get_one_os_connection')).toMatchObject({
      ok: true,
      data: { connected: true, canSend: true },
    });
    expect(await call('executive', 'send_content_plan_posts_to_one_os', args)).toMatchObject({
      ok: false,
      code: 'FORBIDDEN',
    });
    expect(
      await call('marketing_manager', 'send_content_plan_posts_to_one_os', args),
    ).toMatchObject({ ok: true, data: { results: [{ ok: true }] } });
    expect(
      await call('marketing_manager', 'take_content_plan_post_back', {
        id: p.id,
        expectedVersion: (await read(p.id)).version,
      }),
    ).toMatchObject({ ok: true, data: { status: 'ready' } });
  });
});

describe('another workspace, and none', () => {
  it('sends old posts anew to another workspace; disconnecting removes the key', async () => {
    const p = await mk();
    await send(p.id);
    await connect('sk_test_second_zzzz9999');
    expect(await read(p.id)).toMatchObject({ externalRef: null });
    const res = await as('owner').delete<OneOsStatusDto>(LINK);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ connected: false, keyHint: null });
    expect(await sync()).toBe(0);
    expect(
      await withSystem((tx) => tx.oneOsConnection.count(), {
        db: h.systemDb,
        context: { orgId: h.fx.orgA.id },
      }),
    ).toBe(0);
  });
});
