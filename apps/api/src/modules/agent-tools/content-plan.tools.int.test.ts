import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { ToolRunner } from './tool-runner.js';
import type { ToolResult } from './tool.types.js';

// The content plan as Claude uses it: every tool, with the caller's own permissions.

let h: OrgAccessHarness;
beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});
type Role = keyof OrgAccessHarness['fx']['orgA']['users'];
const call = async (role: Role, name: string, args: Record<string, unknown> = {}) =>
  h.app.get(ToolRunner).run(await h.actor(h.fx.orgA.id, h.fx.orgA.users[role]), name, args, {
    channel: 'mcp',
    clientName: 'test',
  });
const data = <T>(res: ToolResult): T => {
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return (res as { data: T }).data;
};
const mm = async <T>(name: string, args: Record<string, unknown> = {}): Promise<T> =>
  data<T>(await call('marketing_manager', `${name}`, args));
interface Post {
  id: string;
  version: number;
  status: string;
}
const tag = () => `M${Date.now()}${Math.random().toString(36).slice(2, 7)}`;

it('plans, publishes, finds, deletes and restores a post', async () => {
  const heading = tag();
  let p = await mm<Post>('create_content_plan_post', {
    plannedDate: '2033-01-05',
    heading,
    status: 'ready',
    channels: [{ channel: 'x', caption: 'Short' }, { channel: 'instagram' }],
  });
  p = await mm<Post>('update_content_plan_post', {
    id: p.id,
    expectedVersion: p.version,
    channels: [
      { channel: 'x', state: 'published', url: 'https://x.example/1' },
      { channel: 'instagram', state: 'published' },
    ],
    rating: 5,
  });
  expect(p).toMatchObject({ status: 'published', rating: 5 });
  const page = await mm<{ total: number }>('list_content_plan_posts', {
    month: '2033-01',
    q: heading,
    channel: 'x',
  });
  expect(page.total).toBe(1);
  p = await mm<Post>('archive_content_plan_post', { id: p.id, expectedVersion: p.version });
  expect(await call('marketing_manager', 'get_content_plan_post', { id: p.id })).toMatchObject({
    ok: false,
    code: 'NOT_FOUND',
  });
  p = await mm<Post>('restore_content_plan_post', { id: p.id, expectedVersion: p.version });
  expect(await mm('get_content_plan_post', { id: p.id })).toMatchObject({ heading });
});

it('keeps an idea, edits it, turns it into a post, and puts another away', async () => {
  const title = tag();
  const idea = await mm<Post>('create_content_plan_idea', { title, channels: ['tiktok'] });
  await mm('update_content_plan_idea', { id: idea.id, expectedVersion: 1, details: 'More' });
  expect(
    await mm('convert_content_plan_idea', {
      id: idea.id,
      expectedVersion: 2,
      plannedDate: '2033-02-01',
    }),
  ).toMatchObject({ heading: title, caption: 'More' });
  const other = await mm<Post>('create_content_plan_idea', { title: tag() });
  await mm('archive_content_plan_idea', { id: other.id, expectedVersion: 1 });
  const open = await mm<{ items: Post[] }>('list_content_plan_ideas', {});
  expect(open.items.map((i) => i.id)).not.toContain(idea.id);
  expect(open.items.map((i) => i.id)).not.toContain(other.id);
});

it('imports a sheet step by step and takes it back', async () => {
  const q = tag();
  const { id } = await mm<{ id: string }>('start_content_plan_import', {
    fileName: 'from-claude.csv',
    headerSignature: q,
    mapping: {},
  });
  await mm('stage_content_plan_import_rows', {
    id,
    rows: [
      { rowNo: 2, data: { plannedDate: '2033-03-01', heading: q } },
      { rowNo: 3, data: { heading: q } },
    ],
  });
  const p = await mm<{ rows: { suggested: string }[] }>('preview_content_plan_import', { id });
  expect(p.rows.map((r) => r.suggested)).toEqual(['insert', 'skip']);
  expect(
    await mm('commit_content_plan_import', { id, decisions: [{ rowNo: 2, action: 'insert' }] }),
  ).toMatchObject({ inserted: 1, skipped: 1 });
  expect(await mm('get_content_plan_import', { id })).toMatchObject({ status: 'committed' });
  expect(await mm('get_content_plan_import_mapping', { signature: q })).toEqual({ mapping: {} });
  expect(await mm('undo_content_plan_import', { id })).toMatchObject({ status: 'undone' });
});

describe('permissions and wrong input', () => {
  const post = { plannedDate: '2033-01-05', heading: 'x' };
  it('an employee has no access, an executive reads only', async () => {
    const no = { ok: false, code: 'FORBIDDEN' };
    expect(await call('employee', 'list_content_plan_posts')).toMatchObject(no);
    expect(await call('employee', 'create_content_plan_idea', { title: 'x' })).toMatchObject(no);
    data(await call('executive', 'list_content_plan_posts'));
    expect(await call('executive', 'create_content_plan_post', post)).toMatchObject(no);
    data(await call('creator_designer', 'create_content_plan_post', post));
  });
  it('explains what is wrong instead of failing', async () => {
    const bad = { ok: false, code: 'VALIDATION' };
    for (const over of [
      { plannedDate: 'tomorrow' },
      { channels: [{ channel: 'myspace' }] },
      { designUrl: 'javascript:alert(1)' },
    ])
      expect(
        await call('marketing_manager', 'create_content_plan_post', { ...post, ...over }),
      ).toMatchObject(bad);
  });
});
