import { randomUUID } from 'node:crypto';
import { withTenant, type Tx } from '@plan/database';
import { CHAT_EVENTS } from '@plan/validation';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  CHAT_PROJECT_LIST_EVENTS,
  createChatProjectListHandler,
  createChatProjectUpdatesHandler,
  type EventHandler,
} from './handlers/index.js';
import { createWorkerFeatureFlags } from './feature-flags.js';
import type { OutboxRecord } from './outbox/types.js';
import { startWorker } from './runtime.js';
import { silentLogger } from './logger.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// What happened in a project is posted in its channel: as plan_worker (its grants and row level security included).

let h: Harness;
let org: string;
let user: { id: string };
let membership: { id: string };
let project: string;
let task: string;
let channel: string;
const pushed: { room: string; event: string }[] = [];
let handler: EventHandler;
let workerDb: Harness['appDb'];

const as = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(org, user.id, fn, { db: h.systemDb });
const flag = (enabled: boolean) =>
  as(
    (tx) => tx.$executeRaw`
      INSERT INTO tenant_feature_flags (organization_id, key, enabled) VALUES (${org}::uuid, 'chat', ${enabled})
      ON CONFLICT (organization_id, key) DO UPDATE SET enabled = EXCLUDED.enabled`,
  );
const messages = () =>
  as((tx) => tx.chatMessage.findMany({ where: { channelId: channel }, orderBy: { seq: 'asc' } }));
const event = (eventType: string, payload: object, resourceId = project): OutboxRecord =>
  ({
    id: randomUUID(),
    organizationId: org,
    eventType,
    resourceId,
    payload: { actorMembershipId: membership.id, ...payload },
  }) as unknown as OutboxRecord;
const done = () => event('task.completed', { taskId: task, projectId: project }, task);

beforeAll(async () => {
  h = await createHarness(inject('infra'));
  workerDb = h.workerDb;
  handler = createChatProjectUpdatesHandler({
    db: workerDb,
    flags: createWorkerFeatureFlags(workerDb, {}),
    realtime: {
      publish: async (room: string, name: string) => void pushed.push({ room, event: name }),
    } as never,
  });
});
beforeEach(async () => {
  pushed.length = 0;
  org = await h.newOrg();
  user = await h.factories.user({ displayName: 'Mona' });
  membership = await h.factories.membership(org, user.id);
  await as(async (tx) => {
    project = (
      await tx.project.create({
        data: {
          organizationId: org,
          title: 'Launch',
          code: 'LNCH',
          ownerMembershipId: membership.id,
          startDate: new Date('2026-12-01'),
          targetDate: new Date('2027-01-31'),
        },
      })
    ).id;
    task = (
      await tx.task.create({
        data: {
          organizationId: org,
          projectId: project,
          number: 1,
          code: 'LNCH-1',
          title: 'Write the brief',
          createdByMembershipId: membership.id,
          updatedByMembershipId: membership.id,
        },
      })
    ).id;
    channel = (
      await tx.chatChannel.create({
        data: {
          organizationId: org,
          kind: 'project',
          visibility: 'private',
          projectId: project,
          createdByUserId: user.id,
        },
      })
    ).id;
  });
  await flag(true);
});
afterEach(async () => {
  await h.stopAll();
});
afterAll(async () => {
  await h?.close();
});

describe('project changes and the list of conversations', () => {
  it('tells the people of the project, and nobody while chat is off', async () => {
    const list = createChatProjectListHandler({
      db: workerDb,
      flags: createWorkerFeatureFlags(workerDb, {}),
      realtime: {
        publish: async (room: string, name: string, data: unknown) => {
          expect(data).toEqual({});
          pushed.push({ room, event: name });
        },
      } as never,
    });
    const people = await Promise.all(
      ['active', 'active', 'suspended'].map(async (status, i) => {
        const u = await h.factories.user({ displayName: `Person ${i}` });
        const m = await h.factories.membership(org, u.id);
        await as(
          (tx) =>
            tx.$executeRaw`UPDATE memberships SET status = ${status}::membership_status WHERE id = ${m.id}::uuid`,
        );
        // the second one is in the organization, not in the project
        if (i !== 1)
          await as((tx) =>
            tx.projectMember.create({
              data: {
                organizationId: org,
                projectId: project,
                membershipId: m.id,
                role: 'contributor',
              },
            }),
          );
        return u.id;
      }),
    );
    for (const type of CHAT_PROJECT_LIST_EVENTS) {
      pushed.length = 0;
      await list.handle(event(type, {}));
      expect(pushed.map((p) => p.room).sort(), type).toEqual(
        [user.id, people[0]!].map((id) => `org:${org}:user:${id}`).sort(),
      );
      expect(new Set(pushed.map((p) => p.event))).toEqual(new Set([CHAT_EVENTS.channels]));
    }
    pushed.length = 0;
    await flag(false);
    await list.handle(event('project.member_added', {}));
    expect(pushed).toEqual([]);
  });
});

describe('project updates in chat', () => {
  it('posts each kind once, in the name of the person who did it, without counting as unread', async () => {
    await handler.handle(done());
    await handler.handle(event('project.status_changed', { from: 'draft', to: 'active' }));
    await handler.handle(event('project.milestone_achieved', { name: 'Beta', nameAr: null }));
    const rows = await messages();
    expect(rows.map((r) => r.updateInfo)).toEqual([
      { type: 'task_completed', taskId: task, code: 'LNCH-1', title: 'Write the brief' },
      { type: 'project_status', status: 'active' },
      { type: 'milestone_achieved', name: 'Beta', nameAr: null },
    ]);
    expect(rows.map((r) => [r.seq, r.rootNo, r.authorUserId])).toEqual([
      [1, 0, user.id],
      [2, 0, user.id],
      [3, 0, user.id],
    ]);
    const ch = await as((tx) => tx.chatChannel.findUniqueOrThrow({ where: { id: channel } }));
    expect([ch.lastSeq, ch.rootCount, ch.lastChange]).toEqual([3, 0, 3]);
    expect(pushed).toHaveLength(3);
    expect(pushed[0]).toEqual({
      room: `org:${org}:res:chat_channel:${channel}`,
      event: 'chat.message',
    });
  });

  it('an event delivered again, also at the same moment, is posted once', async () => {
    const e = done();
    await handler.handle(e);
    await handler.handle(e);
    const twice = event('project.status_changed', { from: 'draft', to: 'active' });
    await Promise.allSettled([handler.handle(twice), handler.handle(twice)]);
    await handler.handle(twice);
    expect(await messages()).toHaveLength(2);
    expect(pushed).toHaveLength(2);
  });

  it('is silent when switched off, when chat is off, in an archived channel and for an archiving', async () => {
    await as((tx) =>
      tx.chatChannel.update({ where: { id: channel }, data: { projectUpdates: false } }),
    );
    await handler.handle(done());
    await as((tx) =>
      tx.chatChannel.update({
        where: { id: channel },
        data: { projectUpdates: true, archivedAt: new Date() },
      }),
    );
    await handler.handle(done());
    await as((tx) => tx.chatChannel.update({ where: { id: channel }, data: { archivedAt: null } }));
    await flag(false);
    await handler.handle(done());
    await flag(true);
    await handler.handle(event('project.status_changed', { from: 'active', to: 'archived' }));
    await handler.handle({ ...done(), payload: {} } as OutboxRecord);
    expect(await messages()).toHaveLength(0);
    expect(pushed).toHaveLength(0);
  });

  it('is wired into the worker', async () => {
    const rt = await startWorker(h.config(), {
      logger: silentLogger,
      transport: h.smtp(),
      invitationConfig: h.invitationConfig,
    });
    try {
      const id = await h.rawEvent(org, 'task.completed', {
        taskId: task,
        projectId: project,
        actorMembershipId: membership.id,
      });
      await h.waitForEvent(org, id, (r) => r.dispatchedAt !== null, 30_000);
      expect(await messages()).toHaveLength(1);
    } finally {
      await rt.stop();
    }
  });
});
