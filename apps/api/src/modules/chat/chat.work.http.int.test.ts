import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { ActingClient } from '@plan/testing';
import type {
  ChatChannelDto,
  ChatMessageDto,
  ChatTaskCardDto,
  ChatTaskSourceDto,
} from '@plan/validation';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  bootOrgAccess,
  type OrgAccessHarness,
  type TestOrg,
} from '../../testing/org-access-harness.js';

// Chat and work: tasks made from messages, task cards, and the switch of the project updates.

type Member = Awaited<ReturnType<TestOrg['addMember']>>;
let h: OrgAccessHarness;
let org: TestOrg;
let people: Record<'lead' | 'ann' | 'cat', Member>;
let lead: ActingClient;
let ann: ActingClient;
let cat: ActingClient;
let project: string;
let n = 0;

const say = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const send = async (as: ActingClient, channel: string, text = 'hello') => {
  const r = await as.post<ChatMessageDto>(`chat/channels/${channel}/messages`, {
    body: say(text),
    clientId: randomUUID(),
  });
  expect(r.status, r.text).toBe(201);
  return r.body;
};
const privateChannel = async (as: ActingClient, who: Member[]) => {
  const r = await as.post<ChatChannelDto>('chat/channels', {
    name: `w-${randomUUID().slice(0, 8)}`,
    visibility: 'private',
    userIds: who.map((m) => m.user.id),
  });
  expect(r.status, r.text).toBe(201);
  return r.body.id;
};
const mkProject = async (members: Member[]) => {
  const r = await h.api.as(org.owner.user, org.org.id).post<{ id: string }>('projects', {
    title: 'Work',
    code: `WRK${++n}`,
    ownerMembershipId: people.lead.membership.id,
    startDate: '2026-12-01',
    targetDate: '2027-03-31',
    members: members.map((m) => ({ membershipId: m.membership.id, role: 'contributor' })),
  });
  expect(r.status, r.text).toBe(201);
  return r.body.id;
};
const makeTask = (as: ActingClient, message: string, extra: object = {}) =>
  as.post<{ task: ChatTaskCardDto; message: ChatMessageDto }>(`chat/messages/${message}/tasks`, {
    projectId: project,
    title: 'From chat',
    ...extra,
  });
const cards = (as: ActingClient, ...ids: string[]) =>
  as.get<ChatTaskCardDto[]>(`chat/tasks?ids=${ids.join(',')}`);

beforeAll(async () => {
  h = await bootOrgAccess(inject('infra'));
  org = await h.freshOrg('chatwork');
  people = {
    lead: await org.addMember('project_manager', { label: 'lead' }),
    ann: await org.addMember('employee', { label: 'ann' }),
    cat: await org.addMember('employee', { label: 'cat' }),
  };
  lead = h.api.as(people.lead.user, org.org.id);
  ann = h.api.as(people.ann.user, org.org.id);
  cat = h.api.as(people.cat.user, org.org.id);
  const on = await h.api
    .as(org.owner.user, org.org.id)
    .patch('settings/feature-flags', { flags: { chat: true } });
  expect(on.status, on.text).toBe(200);
  project = await mkProject([people.ann]);
});
afterAll(async () => {
  await h?.close();
});

describe('a task from a message', () => {
  it('is a normal task, linked both ways', async () => {
    const ch = await privateChannel(lead, [people.ann]);
    const m = await send(ann, ch, 'The logo is wrong');
    const r = await makeTask(lead, m.id, {
      title: 'Fix the logo',
      dueDate: '2027-01-10',
      assigneeMembershipIds: [people.ann.membership.id],
    });
    expect(r.status, r.text).toBe(201);
    expect(r.body.task).toMatchObject({
      title: 'Fix the logo',
      projectId: project,
      dueDate: '2027-01-10',
      overdue: false,
      assignees: [{ userId: people.ann.user.id, displayName: 'ann' }],
    });
    expect(r.body.message).toMatchObject({ id: m.id, taskIds: [r.body.task.id], version: 1 });
    expect(r.body.message.changeNo).toBeGreaterThan(m.changeNo);
    expect((await lead.get<{ title: string }>(`tasks/${r.body.task.id}`)).body.title).toBe(
      'Fix the logo',
    );
    const back = await ann.get<ChatTaskSourceDto[]>(`chat/tasks/${r.body.task.id}/messages`);
    expect(back.body).toEqual([
      expect.objectContaining({ messageId: m.id, channelId: ch, text: 'The logo is wrong' }),
    ]);
  });

  it('needs the conversation AND the right to create tasks in the project; nothing is left behind', async () => {
    const count = async () =>
      (await lead.get<{ items: unknown[] }>(`projects/${project}/tasks?limit=100`)).body.items
        .length;
    const before = await count();
    const hidden = await send(ann, await privateChannel(ann, []));
    expect((await makeTask(lead, hidden.id)).status).toBe(404);
    const shared = await send(ann, await privateChannel(ann, [people.cat, people.lead]));
    expect((await makeTask(cat, shared.id)).status).toBe(404);
    expect((await ann.delete(`chat/messages/${shared.id}`)).status).toBe(204);
    expect((await makeTask(lead, shared.id)).status).toBe(409);
    expect(await count()).toBe(before);
  });

  it('a message gives at most ten tasks, also when they are made at the same moment', async () => {
    const m = await send(lead, await privateChannel(lead, []));
    const all = await Promise.all(Array.from({ length: 12 }, () => makeTask(lead, m.id)));
    expect(all.filter((r) => r.status === 201)).toHaveLength(10);
    expect(all.filter((r) => r.status === 409)).toHaveLength(2);
  });
});

describe('task cards', () => {
  it('show a task to those who may read it and say nothing about it to the others', async () => {
    const ch = await privateChannel(lead, [people.ann, people.cat]);
    const m = await send(lead, ch, 'please look');
    const id = (await makeTask(lead, m.id)).body.task.id;
    expect((await cards(ann, id)).body.map((c) => c.id)).toEqual([id]);
    const none = await cards(cat, id, randomUUID());
    expect(none.status).toBe(200);
    expect(none.body).toEqual([]);
    // The outsider sees the message and the id, never the title or the code of the task.
    const seen = await cat.get(`chat/channels/${ch}/messages`);
    expect(seen.text).toContain(id);
    expect(seen.text).not.toContain('From chat');
    expect((await cat.get(`chat/tasks/${id}/messages`)).status).toBe(404);
  });

  it('the way back to a message is shown only to people in that conversation', async () => {
    const m = await send(lead, await privateChannel(lead, []), 'between us');
    const id = (await makeTask(lead, m.id)).body.task.id;
    expect((await lead.get<unknown[]>(`chat/tasks/${id}/messages`)).body).toHaveLength(1);
    expect((await ann.get<unknown[]>(`chat/tasks/${id}/messages`)).body).toEqual([]);
  });

  it('checks the list of ids', async () => {
    expect((await ann.get('chat/tasks?ids=x')).status).toBe(400);
    expect((await ann.get('chat/tasks')).status).toBe(400);
    const many = Array.from({ length: 51 }, () => randomUUID());
    expect((await cards(ann, ...many)).status).toBe(400);
  });
});

describe('project updates', () => {
  const channelOf = async (as: ActingClient, projectId: string) =>
    (await as.get<ChatChannelDto[]>('chat/channels')).body.find((c) => c.projectId === projectId)!;
  const set = (as: ActingClient, id: string, on: boolean) =>
    as.post<ChatChannelDto>(`chat/channels/${id}/project-updates`, { on });

  it('are switched by whoever runs the project, in its channel only', async () => {
    const ch = await channelOf(ann, project);
    expect(ch).toMatchObject({ projectUpdates: true, capabilities: { projectUpdates: false } });
    expect((await channelOf(lead, project)).capabilities.projectUpdates).toBe(true);
    expect((await set(ann, ch.id, false)).status).toBe(403);
    expect((await set(cat, ch.id, false)).status).toBe(404);
    const off = await set(lead, ch.id, false);
    expect(off.status, off.text).toBe(200);
    expect(off.body.projectUpdates).toBe(false);
    expect((await set(lead, ch.id, true)).body.projectUpdates).toBe(true);
    expect((await set(lead, await privateChannel(lead, []), true)).status).toBe(422);
  });

  it('cannot be edited, not even by the person named as its author', async () => {
    const ch = await channelOf(ann, project);
    const m = await send(ann, ch.id);
    await h.systemDb.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('app.org_id', ${org.org.id}, true)`;
      await tx.$executeRaw`
        UPDATE chat_messages SET update_info = '{"type":"project_status","status":"active"}'::jsonb
         WHERE id = ${m.id}::uuid`;
    });
    const r = await ann.patch(`chat/messages/${m.id}`, { body: say('changed') });
    expect(r.status).toBe(403);
  });
});
