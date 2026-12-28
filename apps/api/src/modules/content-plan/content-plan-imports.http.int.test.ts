import 'reflect-metadata';
import { expectForbidden, expectUnauthorized } from '@plan/testing';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { makeKit, uuid0 } from '../sprints/planning.test-support.js';
import type { ImportPreviewDto, ImportResultDto } from './imports.service.js';
import type { PlanPostDto, PlanPostPage } from './posts.service.js';

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
const k = makeKit(() => h);
const { as, expectErr, mkProject, audit } = k;
const mm = () => as('marketing_manager');
const POSTS = 'content-plan/posts';
const IMPORTS = 'content-plan/imports';
let seq = 0;
const tag = () => `I${Date.now()}${++seq}`;
type Row = { rowNo: number; postId?: string; data: Record<string, unknown> };
const row = (rowNo: number, heading: string, over: Record<string, unknown> = {}): Row => ({
  rowNo,
  data: { plannedDate: '2032-03-01', heading, ...over },
});

async function start(over: object = {}): Promise<string> {
  const res = await mm().post<ImportResultDto>(IMPORTS, {
    fileName: 'plan.xlsx',
    sheetName: 'March',
    headerSignature: tag(),
    mapping: {},
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}
const stage = (id: string, rows: Row[]) => mm().put(`${IMPORTS}/${id}/rows`, { rows });
async function staged(rows: Row[]): Promise<string> {
  const id = await start();
  const res = await stage(id, rows);
  expect(res.status, res.text).toBe(200);
  return id;
}
const preview = async (id: string) => {
  const res = await mm().get<ImportPreviewDto>(`${IMPORTS}/${id}/preview`);
  expect(res.status, res.text).toBe(200);
  return res.body;
};
type Action = 'insert' | 'update' | 'skip';
const commit = (id: string, actions: Record<number, Action>) =>
  mm().post<ImportResultDto>(`${IMPORTS}/${id}/commit`, {
    decisions: Object.entries(actions).map(([n, action]) => ({ rowNo: Number(n), action })),
  });
const undo = (id: string) => mm().post<ImportResultDto>(`${IMPORTS}/${id}/undo`, {});
const find = async (q: string) =>
  (await mm().get<PlanPostPage>(`${POSTS}?q=${q}&pageSize=200`)).body;
const mk = async (over: object): Promise<PlanPostDto> => {
  const res = await mm().post<PlanPostDto>(POSTS, { plannedDate: '2032-03-01', ...over });
  expect(res.status, res.text).toBe(201);
  return res.body;
};
const codes = (p: ImportPreviewDto, rowNo: number) =>
  p.rows.find((r) => r.rowNo === rowNo)!.issues.map((i) => i.code);

describe('access', () => {
  it.each([
    ['GET', `${IMPORTS}/last-mapping?signature=a`],
    ['POST', IMPORTS],
    ['GET', `${IMPORTS}/${uuid0}`],
    ['PUT', `${IMPORTS}/${uuid0}/rows`],
    ['GET', `${IMPORTS}/${uuid0}/preview`],
    ['POST', `${IMPORTS}/${uuid0}/commit`],
    ['POST', `${IMPORTS}/${uuid0}/undo`],
  ])('%s /%s: 401 without a token, 403 for a reader', async (method, path) => {
    const body = method === 'GET' ? undefined : {};
    expectUnauthorized(await h.api.anonymous(h.fx.orgA.id).request(method, path, { body }));
    expectForbidden(await as('executive').request(method, path, { body }));
  });

  it('an import exists only for the person who started it', async () => {
    const id = await staged([row(2, tag())]);
    for (const who of [as('owner'), h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id)]) {
      await expectErr(await who.get(`${IMPORTS}/${id}`), 404, 'NOT_FOUND');
      await expectErr(await who.get(`${IMPORTS}/${id}/preview`), 404, 'NOT_FOUND');
      await expectErr(
        await who.post(`${IMPORTS}/${id}/commit`, { decisions: [] }),
        404,
        'NOT_FOUND',
      );
      await expectErr(await who.post(`${IMPORTS}/${id}/undo`, {}), 404, 'NOT_FOUND');
    }
  });
});

describe('review', () => {
  it('names problems and duplicates, and writes nothing', async () => {
    const q = tag();
    const old = await mk({ heading: `${q} Same`, product: 'Course' });
    const hidden = await mkProject();
    const secret = await as('owner').post<PlanPostDto>(POSTS, {
      plannedDate: '2032-03-01',
      heading: `${q} hidden`,
      projectId: hidden.id,
    });
    const id = await staged([
      row(2, `${q} new`),
      row(3, `${q}   SAME!`, { product: 'course' }),
      { ...row(4, `${q} by id`), postId: old.id },
      row(5, `${q} twice`),
      row(6, `${q} twice`),
      row(7, ''),
      { rowNo: 8, data: { heading: q } },
      { ...row(9, q), postId: uuid0 },
      { ...row(10, q), postId: secret.body.id },
      row(11, `${q} p`, { projectId: hidden.id }),
      row(12, `${q} long`, { caption: 'x'.repeat(281), channels: [{ channel: 'x' }] }),
      row(13, `${q} odd`, { surprise: { a: 1 } }),
    ]);
    const p = await preview(id);
    const s = Object.fromEntries(p.rows.map((r) => [r.rowNo, [r.duplicate?.kind, r.suggested]]));
    expect(s).toMatchObject({
      2: [undefined, 'insert'],
      3: ['content', 'skip'],
      4: ['id', 'update'],
      5: [undefined, 'insert'],
      6: ['in_file', 'skip'],
      7: [undefined, 'skip'],
      12: [undefined, 'insert'],
      13: [undefined, 'skip'],
    });
    expect(codes(p, 7)).toEqual(['heading_missing']);
    expect(codes(p, 8)).toEqual(['date_missing']);
    expect(codes(p, 9)).toEqual(['post_unknown']);
    expect(codes(p, 10)).toEqual(codes(p, 9)); // a hidden post reads exactly like one that never existed
    expect(codes(p, 11)).toEqual(['target_unknown']);
    expect(codes(p, 12)).toEqual(['x_too_long']);
    expect(p.posts.map((x) => x.id)).toEqual([old.id]);
    expect((await find(q)).total).toBe(1);
  });

  it('a corrected row replaces the first version', async () => {
    const id = await staged([row(2, '')]);
    await stage(id, [row(2, tag())]);
    const p = await preview(id);
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]!.issues).toEqual([]);
  });

  it('text the database cannot store does not break the import', async () => {
    const q = tag();
    const id = await staged([row(2, `${q}\0`, { caption: 'half \ud83d emoji 😀' })]);
    expect((await commit(id, { 2: 'insert' })).status).toBe(200);
    expect((await find(q)).items[0]).toMatchObject({ heading: q, caption: 'half  emoji 😀' });
  });
});

describe('commit', () => {
  it('does what was decided; no decision and errors stay out', async () => {
    const q = tag();
    const old = await mk({
      heading: `${q} old`,
      caption: 'Keep me',
      status: 'scheduled',
      channels: [
        { channel: 'x', state: 'published', url: 'https://x.example/1', views: 9 },
        { channel: 'facebook' },
      ],
    });
    const id = await staged([
      row(2, `${q} new`, { status: 'published', channels: [{ channel: 'x' }], rating: 4 }),
      {
        ...row(3, `${q} changed`, {
          status: 'scheduled',
          channels: [{ channel: 'x' }, { channel: 'facebook' }],
        }),
        postId: old.id,
      },
      row(4, `${q} undecided`),
      row(5, `${q} no`),
      row(6, ''),
    ]);
    const res = await commit(id, { 2: 'insert', 3: 'update', 5: 'skip', 6: 'insert' });
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({
      status: 'committed',
      inserted: 1,
      updated: 1,
      skipped: 3,
      firstDate: '2032-03-01',
      notImported: [
        { rowNo: 4, reason: 'no_decision' },
        { rowNo: 5, reason: 'ignored' },
        { rowNo: 6, reason: 'heading_missing' },
      ],
    });
    const items = (await find(q)).items;
    expect(items).toHaveLength(2);
    expect(items.find((i) => i.heading.endsWith('new'))).toMatchObject({
      status: 'published',
      rating: 4,
    });
    const changed = items.find((i) => i.id === old.id)!;
    expect(changed).toMatchObject({ heading: `${q} changed`, caption: 'Keep me', views: 9 });
    expect(changed.channels.find((c) => c.channel === 'x')).toMatchObject({
      state: 'published',
      url: 'https://x.example/1',
    });
    const log = (await audit(h.fx.orgA.id, 'content_plan.import_commit')).filter(
      (a) => a.resourceId === id,
    );
    expect(log).toHaveLength(1);
    expect(log[0]!.summary).toMatchObject({ fileName: 'plan.xlsx', inserted: 1, updated: 1 });
  });

  it('runs once, also when sent twice at the same moment', async () => {
    const q = tag();
    const id = await staged([row(2, q)]);
    const both = await Promise.all([commit(id, { 2: 'insert' }), commit(id, { 2: 'insert' })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    await expectErr(await commit(id, { 2: 'insert' }), 409, 'IMPORT_NOT_STAGED');
    await expectErr(await stage(id, [row(3, q)]), 409, 'IMPORT_NOT_STAGED');
    expect((await find(q)).total).toBe(1);
  });

  it('one post is updated at most once per file', async () => {
    const old = await mk({ heading: tag() });
    const id = await staged([
      { ...row(2, 'First'), postId: old.id },
      { ...row(3, 'Second'), postId: old.id },
    ]);
    const res = await commit(id, { 2: 'update', 3: 'update' });
    expect(res.body).toMatchObject({
      updated: 1,
      notImported: [{ rowNo: 3, reason: 'duplicate_in_file' }],
    });
  });

  it('a full file of 1000 rows goes in and out; one more row is refused', async () => {
    const q = tag();
    const id = await start();
    for (let c = 0; c < 10; c++) {
      const rows = Array.from({ length: 100 }, (_, i) =>
        row(c * 100 + i + 2, `${q} ${c * 100 + i}`, { channels: [{ channel: 'x' }] }),
      );
      expect((await stage(id, rows)).status).toBe(200);
    }
    await expectErr(await stage(id, [row(5000, q)]), 422, 'IMPORT_TOO_LARGE');
    const actions = Object.fromEntries(
      Array.from({ length: 1000 }, (_, i) => [i + 2, 'insert' as const]),
    );
    const res = await commit(id, actions);
    expect(res.status, res.text).toBe(200);
    expect(res.body.inserted).toBe(1000);
    expect((await find(q)).total).toBe(1000);
    expect((await undo(id)).body.kept).toEqual([]);
    expect((await find(q)).total).toBe(0);
  }, 90_000);
});

describe('undo', () => {
  it('takes new posts out, gives updated ones their old values back, and keeps later work', async () => {
    const q = tag();
    const old = await mk({
      heading: `${q} old`,
      status: 'published',
      channels: [{ channel: 'x', url: 'https://x.example/1', views: 3 }],
    });
    const id = await staged([
      row(2, `${q} a`),
      row(3, `${q} b`),
      { ...row(4, `${q} changed`, { channels: [{ channel: 'tiktok' }] }), postId: old.id },
    ]);
    expect((await commit(id, { 2: 'insert', 3: 'insert', 4: 'update' })).status).toBe(200);
    const b = (await find(`${q}%20b`)).items[0]!;
    await mm().patch(`${POSTS}/${b.id}`, { expectedVersion: b.version, notes: 'worked on' });
    const res = await undo(id);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toMatchObject({ status: 'undone', kept: [{ rowNo: 3, postId: b.id }] });
    const items = (await find(q)).items;
    expect(items.map((i) => i.heading).sort()).toEqual([`${q} b`, `${q} old`]);
    expect(items.find((i) => i.id === old.id)).toMatchObject({
      status: 'published',
      channels: [{ channel: 'x', state: 'published', url: 'https://x.example/1', views: 3 }],
    });
    await expectErr(await undo(id), 409, 'IMPORT_NOT_COMMITTED');
  });

  it('there is nothing to undo before the import', async () => {
    await expectErr(await undo(await staged([row(2, tag())])), 409, 'IMPORT_NOT_COMMITTED');
  });
});

it('remembers the column mapping of a finished import for the same headers', async () => {
  const headerSignature = tag();
  const mapping = { columns: ['date', null, 'heading'] };
  const get = async () =>
    (await mm().get(`${IMPORTS}/last-mapping?signature=${headerSignature}`)).body;
  const id = await start({ headerSignature, mapping });
  expect(await get()).toEqual({ mapping: null });
  await stage(id, [row(2, tag())]);
  await commit(id, { 2: 'insert' });
  expect(await get()).toEqual({ mapping });
});
