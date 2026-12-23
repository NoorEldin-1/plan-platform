import { randomUUID } from 'node:crypto';
import { withSystem, type Tx } from '@plan/database';
import { finalKey } from '@plan/storage';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ChatRetentionJob } from './chat-retention/chat-retention.js';
import { silentLogger } from './logger.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// Chat retention: old messages go with everything that belongs to them, threads go as a whole, legal holds win, and an
// organization that chose nothing keeps everything.

let h: Harness;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const NOW = new Date('2027-03-15T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
const DOC = JSON.stringify({ type: 'doc', content: [] });

async function world(days: number | null) {
  const orgId = await h.newOrg();
  const annUser = await h.factories.user({ displayName: 'Ann' });
  const bobUser = await h.factories.user({ displayName: 'Bob' });
  const ann = {
    userId: annUser.id,
    membershipId: (await h.factories.membership(orgId, annUser.id)).id,
  };
  const bob = {
    userId: bobUser.id,
    membershipId: (await h.factories.membership(orgId, bobUser.id)).id,
  };
  const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    withSystem(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', ${ann.userId}, true)`;
        return fn(tx);
      },
      { db: h.systemDb, context: { orgId } },
    );
  if (days !== null)
    await sys(
      (tx) =>
        tx.$executeRaw`INSERT INTO tenant_settings (organization_id, chat_retention_days) VALUES (${orgId}::uuid, ${days})`,
    );
  const channel = (projectId: string | null = null) =>
    sys(async (tx) => {
      const c = await tx.chatChannel.create({
        data: {
          organizationId: orgId,
          kind: projectId ? 'project' : 'channel',
          visibility: 'private',
          name: projectId ? null : 'secret',
          projectId,
          createdByUserId: ann.userId,
        },
      });
      await tx.chatChannelMember.create({
        data: { organizationId: orgId, channelId: c.id, userId: ann.userId },
      });
      return c.id;
    });
  const message = (channelId: string, author: string, createdAt: Date, parentId?: string) =>
    sys(async (tx) => {
      const [c] = await tx.$queryRaw<{ last_seq: number; root_count: number }[]>`
        UPDATE chat_channels SET last_seq = last_seq + 1, last_change = last_change + 1,
               root_count = root_count + ${parentId ? 0 : 1}
         WHERE id = ${channelId}::uuid RETURNING last_seq, root_count`;
      const id = randomUUID();
      await tx.$executeRaw`
        INSERT INTO chat_messages (id, organization_id, channel_id, seq, root_no, change_no, parent_id, author_user_id,
                                   client_id, body, body_text, created_at)
        VALUES (${id}::uuid, ${orgId}::uuid, ${channelId}::uuid, ${c!.last_seq}, ${c!.root_count}, ${c!.last_seq},
                ${parentId ?? null}::uuid, ${author}::uuid, gen_random_uuid(), ${DOC}::jsonb, 'words', ${createdAt})`;
      return id;
    });
  const left = (channelId: string) =>
    sys(async (tx) =>
      (
        await tx.chatMessage.findMany({
          where: { channelId },
          orderBy: { seq: 'asc' },
          select: { id: true },
        })
      ).map((m) => m.id),
    );
  const hold = (scope: 'user' | 'project', id: string) =>
    sys((tx) =>
      tx.legalHold.create({
        data: {
          organizationId: orgId,
          scope,
          ...(scope === 'user' ? { userId: id } : { projectId: id }),
          reason: 'Court case',
          placedByMembershipId: ann.membershipId,
        },
      }),
    );
  return { orgId, ann, bob, sys, channel, message, left, hold };
}

const job = (remove: (key: string) => Promise<void> = () => Promise.resolve(), threads = 100) =>
  new ChatRetentionJob({
    db: h.workerDb,
    logger: silentLogger,
    store: { delete: remove },
    options: { intervalMs: 60_000, batchSize: 500, threads },
    clock: () => NOW,
  });

describe('chat retention', () => {
  it('deletes old threads with all that belongs to them; a thread with a recent answer stays', async () => {
    const w = await world(30);
    const ch = await w.channel();
    const old = await w.message(ch, w.ann.userId, daysAgo(40));
    const reply = await w.message(ch, w.bob.userId, daysAgo(39), old);
    const alive = await w.message(ch, w.ann.userId, daysAgo(40));
    const answer = await w.message(ch, w.bob.userId, daysAgo(2), alive);
    const recent = await w.message(ch, w.ann.userId, daysAgo(29));
    const file = randomUUID();
    await w.sys(async (tx) => {
      const own = { organizationId: w.orgId, messageId: old };
      await tx.$executeRaw`
        INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name,
                           declared_mime, detected_mime, size_bytes, sha256, storage_key, status, scanned_at, expires_at,
                           completed_at)
        VALUES (${file}::uuid, ${w.orgId}::uuid, ${w.ann.membershipId}::uuid, 'chat_channel', ${ch}::uuid, 'a.txt',
                'text/plain', 'text/plain', 3, repeat('a', 64), ${finalKey(w.orgId, file)}, 'clean', now(), now(), now())`;
      await tx.chatAttachment.create({
        data: { ...own, channelId: ch, fileId: file, position: 0 },
      });
      await tx.chatReaction.create({
        data: { ...own, channelId: ch, userId: w.bob.userId, emoji: 'x' },
      });
      await tx.chatMention.create({
        data: { ...own, channelId: ch, mentionedUserId: w.ann.userId, seq: 1 },
      });
      await tx.chatMessageRevision.create({
        data: { ...own, revision: 1, body: JSON.parse(DOC), editedByUserId: w.ann.userId },
      });
      for (const messageId of [old, recent])
        await tx.$executeRaw`
          INSERT INTO notifications (organization_id, recipient_user_id, event_type, category, dedup_key, title, body,
                                     resource_type, resource_id, data)
          VALUES (${w.orgId}::uuid, ${w.ann.userId}::uuid, 'chat.mention', 'mention', ${messageId}, '{"en":"t"}'::jsonb,
                  '{"en":"words"}'::jsonb, 'chat_channel', ${ch}::uuid, ${JSON.stringify({ messageId })}::jsonb)`;
    });

    // The files cannot be removed: nothing is lost, the next scan tries again.
    const down = await job(() => Promise.reject(new Error('down'))).tick();
    expect(down).toMatchObject({ failed: 1, messages: 0 });
    expect(await w.left(ch)).toEqual([old, reply, alive, answer, recent]);

    const removed: string[] = [];
    const r = await job((k) => Promise.resolve(void removed.push(k))).tick();
    expect(r).toMatchObject({ failed: 0, messages: 2, files: 1 });
    expect(removed).toContain(finalKey(w.orgId, file));
    expect(await w.left(ch)).toEqual([alive, answer, recent]);
    await w.sys(async (tx) => {
      const own = { where: { organizationId: w.orgId, messageId: old } };
      expect(await tx.chatAttachment.count(own)).toBe(0);
      expect(await tx.chatReaction.count(own)).toBe(0);
      expect(await tx.chatMention.count(own)).toBe(0);
      expect(await tx.chatMessageRevision.count(own)).toBe(0);
      expect(await tx.storedFile.count({ where: { id: file } })).toBe(0);
      const told = await tx.notification.findMany({ where: { recipientUserId: w.ann.userId } });
      expect(new Map(told.map((n) => [n.dedupKey, n.body]))).toEqual(
        new Map<string, unknown>([
          [old, null],
          [recent, { en: 'words' }],
        ]),
      );
    });
    expect(await job().tick()).toMatchObject({ failed: 0, messages: 0 });
  });

  it('keeps what a legal hold covers: a person anywhere in the thread, or the project', async () => {
    const w = await world(30);
    const ch = await w.channel();
    const byBob = await w.message(ch, w.bob.userId, daysAgo(50));
    const answered = await w.message(ch, w.ann.userId, daysAgo(50));
    const byBobToo = await w.message(ch, w.bob.userId, daysAgo(49), answered);
    const free = await w.message(ch, w.ann.userId, daysAgo(50));
    const [project] = await w.sys(
      (tx) => tx.$queryRaw<{ id: string }[]>`
        INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status,
                              visibility, created_by_membership_id)
        VALUES (${w.orgId}::uuid, 'CR', 'Held', ${w.ann.membershipId}::uuid, '2026-01-01', '2028-06-30', 'active',
                'org', ${w.ann.membershipId}::uuid) RETURNING id::text AS id`,
    );
    const pch = await w.channel(project!.id);
    const inProject = await w.message(pch, w.ann.userId, daysAgo(50));
    await w.hold('user', w.bob.userId);
    await w.hold('project', project!.id);

    expect(await job().tick()).toMatchObject({ failed: 0, messages: 1 });
    expect(await w.left(ch)).toEqual([byBob, answered, byBobToo]);
    expect(await w.left(ch)).not.toContain(free);
    expect(await w.left(pch)).toEqual([inProject]);
  });

  it('deletes nothing where no limit was chosen, and works through many in small steps', async () => {
    const [off, on] = [await world(null), await world(60)];
    const kept = await off.channel();
    await off.message(kept, off.ann.userId, daysAgo(3000));
    const ch = await on.channel();
    for (let i = 0; i < 7; i++) await on.message(ch, on.ann.userId, daysAgo(61 + i));
    const last = await on.message(ch, on.ann.userId, daysAgo(59));
    expect(await job(undefined, 3).tick()).toMatchObject({ failed: 0, messages: 7 });
    expect(await on.left(ch)).toEqual([last]);
    expect(await off.left(kept)).toHaveLength(1);
  });

  it('the purge refuses another organization than the one of the context', async () => {
    const [a, b] = [await world(30), await world(30)];
    await expect(
      h.workerDb.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.org_id', ${b.orgId}, true)`;
        await tx.$queryRaw`SELECT * FROM plan_chat_retention_purge(${a.orgId}::uuid, now(), 10)`;
      }),
    ).rejects.toThrow(/tenant context/);
  });
});
