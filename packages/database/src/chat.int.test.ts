import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createOrgFixture,
  createPermission,
  inTx,
  isError,
  makePool,
  probe,
  type OrgFixture,
  type Queryable,
} from './testing/harness.js';
import './testing/provided.js';

// Chat at the database level, as the runtime role: who can read a conversation, order and duplicate protection, and
// that the pages people open all day are served by an index.

const urls = inject('pgUrls');
let app: pg.Pool;
let worker: pg.Pool;
let migrator: pg.Pool;
let A: OrgFixture;
let B: OrgFixture;
let open: string;
let secret: string;
let dm: string;

const DOC = JSON.stringify({ type: 'doc', content: [] });
const member = (f: OrgFixture) => ({ orgId: f.orgId, userId: f.userId });
const other = (f: OrgFixture) => ({ orgId: f.orgId, userId: f.otherUserId });

async function channel(
  c: Queryable,
  org: string,
  creator: string,
  kind: string,
  visibility: string,
  members: string[],
): Promise<string> {
  const { rows } = await c.query(
    `INSERT INTO chat_channels (organization_id, kind, visibility, name, dm_key, created_by_user_id)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      org,
      kind,
      visibility,
      kind === 'channel' ? `c-${randomUUID()}` : null,
      kind === 'dm' ? randomUUID() : null,
      creator,
    ],
  );
  const id = rows[0].id as string;
  for (const u of members)
    await c.query(
      `INSERT INTO chat_channel_members (organization_id, channel_id, user_id) VALUES ($1, $2, $3)`,
      [org, id, u],
    );
  return id;
}

/** The way the API sends: numbers come from the channel row, under its lock. */
async function send(
  c: Queryable,
  org: string,
  channelId: string,
  author: string,
  clientId: string = randomUUID(),
): Promise<{ id: string; seq: number }> {
  const { rows } = await c.query(
    `WITH ch AS (
       UPDATE chat_channels SET last_seq = last_seq + 1, root_count = root_count + 1, last_change = last_change + 1
        WHERE organization_id = $1 AND id = $2 RETURNING last_seq, root_count, last_change)
     INSERT INTO chat_messages (organization_id, channel_id, seq, root_no, change_no, author_user_id, client_id, body, body_text)
     SELECT $1, $2, ch.last_seq, ch.root_count, ch.last_change, $3, $4, $5::jsonb, 'hi' FROM ch RETURNING id, seq`,
    [org, channelId, author, clientId, DOC],
  );
  return rows[0] as { id: string; seq: number };
}

beforeAll(async () => {
  app = makePool(urls.app, 12);
  worker = makePool(urls.worker);
  migrator = makePool(urls.migrator);
  const permissionId = await createPermission(migrator);
  A = await createOrgFixture(app, 'a', permissionId);
  B = await createOrgFixture(app, 'b', permissionId);
  await inTx(app, other(A), async (c) => {
    open = await channel(c, A.orgId, A.otherUserId, 'channel', 'public', [A.otherUserId]);
    secret = await channel(c, A.orgId, A.otherUserId, 'channel', 'private', [A.otherUserId]);
    dm = await channel(c, A.orgId, A.otherUserId, 'dm', 'private', [A.otherUserId]);
    for (const id of [open, secret, dm]) await send(c, A.orgId, id, A.otherUserId);
  });
});

afterAll(async () => {
  await Promise.all([app.end(), worker.end(), migrator.end()]);
});

const count = async (ctx: { orgId?: string; userId?: string }, table: string, id: string) => {
  const col = table === 'chat_channels' ? 'id' : 'channel_id';
  const r = await probe(app, ctx, `SELECT count(*)::int AS n FROM ${table} WHERE ${col} = $1`, [
    id,
  ]);
  if (isError(r)) throw r.error;
  return r.rows[0]!.n;
};

describe('who can read', () => {
  it('a member reads the private channel and the direct message', async () => {
    for (const id of [secret, dm]) {
      expect(await count(other(A), 'chat_channels', id)).toBe(1);
      expect(await count(other(A), 'chat_messages', id)).toBe(1);
    }
  });

  it('the OWNER of the organization reads nothing of a private channel or direct message', async () => {
    for (const id of [secret, dm]) {
      expect(await count(member(A), 'chat_channels', id)).toBe(0);
      expect(await count(member(A), 'chat_messages', id)).toBe(0);
    }
    expect(await count(member(A), 'chat_messages', open)).toBe(1);
  });

  it('a non-member cannot write into, or change, a private channel', async () => {
    const ins = await probe(
      app,
      member(A),
      `INSERT INTO chat_messages (organization_id, channel_id, seq, root_no, change_no, author_user_id, client_id, body, body_text)
       VALUES ($1, $2, 99, 99, 99, $3, gen_random_uuid(), $4::jsonb, 'x')`,
      [A.orgId, secret, A.userId, DOC],
    );
    expect(isError(ins) && ins.error.code).toBe('42501');
    const upd = await probe(app, member(A), `UPDATE chat_channels SET topic = 'x' WHERE id = $1`, [
      secret,
    ]);
    expect(!isError(upd) && upd.rowCount).toBe(0);
  });

  it('somebody who left (joined = false) reads nothing any more', async () => {
    const id = await inTx(app, other(A), async (c) => {
      const ch = await channel(c, A.orgId, A.otherUserId, 'channel', 'private', [
        A.otherUserId,
        A.userId,
      ]);
      await send(c, A.orgId, ch, A.otherUserId);
      return ch;
    });
    expect(await count(member(A), 'chat_messages', id)).toBe(1);
    await inTx(app, other(A), (c) =>
      c.query(
        `UPDATE chat_channel_members SET joined = false WHERE channel_id = $1 AND user_id = $2`,
        [id, A.userId],
      ),
    );
    expect(await count(member(A), 'chat_messages', id)).toBe(0);
  });

  it('another organization and a missing context read nothing, and the worker never reads what was written', async () => {
    for (const id of [open, secret, dm]) {
      expect(await count(member(B), 'chat_messages', id)).toBe(0);
      expect(await count({}, 'chat_messages', id)).toBe(0);
    }
    // It writes project updates, so it knows where a message is, not what it says.
    for (const sql of [
      'SELECT body FROM chat_messages',
      'SELECT body_text FROM chat_messages',
      'UPDATE chat_messages SET body = body',
      'DELETE FROM chat_messages',
      'SELECT 1 FROM chat_task_links',
    ]) {
      const w = await probe(worker, member(A), sql);
      expect(isError(w) && w.error.code, sql).toBe('42501');
    }
  });
});

describe('order and duplicates', () => {
  it('50 parallel sends get 50 different, gapless numbers', async () => {
    const id = await inTx(app, member(A), (c) =>
      channel(c, A.orgId, A.userId, 'channel', 'public', [A.userId]),
    );
    const sent = await Promise.all(
      Array.from({ length: 50 }, () => inTx(app, member(A), (c) => send(c, A.orgId, id, A.userId))),
    );
    expect(sent.map((s) => s.seq).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 1),
    );
  });

  it('the same clientId cannot be stored twice, and the failed try leaves no gap', async () => {
    const id = await inTx(app, member(A), (c) =>
      channel(c, A.orgId, A.userId, 'channel', 'public', [A.userId]),
    );
    const clientId = randomUUID();
    await inTx(app, member(A), (c) => send(c, A.orgId, id, A.userId, clientId));
    await expect(
      inTx(app, member(A), (c) => send(c, A.orgId, id, A.userId, clientId)),
    ).rejects.toMatchObject({ code: '23505' });
    expect((await inTx(app, member(A), (c) => send(c, A.orgId, id, A.userId))).seq).toBe(2);
  });

  it('messages cannot be deleted, moved or given another author', async () => {
    for (const sql of [
      'DELETE FROM chat_messages',
      'UPDATE chat_messages SET seq = 1',
      'UPDATE chat_messages SET author_user_id = author_user_id',
      'UPDATE chat_mentions SET seq = 1',
      'DELETE FROM chat_message_revisions',
    ]) {
      const r = await probe(app, member(A), sql);
      expect(isError(r) && r.error.code, sql).toBe('42501');
    }
  });
});

describe('speed', () => {
  it('a page, a thread and a catch-up are index scans on a long channel', async () => {
    const id = await inTx(app, member(A), async (c) => {
      const ch = await channel(c, A.orgId, A.userId, 'channel', 'public', [A.userId]);
      await c.query(
        `INSERT INTO chat_messages (organization_id, channel_id, seq, root_no, change_no, author_user_id, client_id, body, body_text)
         SELECT $1, $2, g, g, g, $3, gen_random_uuid(), $4::jsonb, 'm' FROM generate_series(1, 20000) g`,
        [A.orgId, ch, A.userId, DOC],
      );
      return ch;
    });
    await migrator.query('ANALYZE chat_messages');
    const plan = async (where: string) => {
      const r = await probe(
        app,
        member(A),
        `EXPLAIN SELECT * FROM chat_messages WHERE organization_id = '${A.orgId}' AND ${where} LIMIT 50`,
      );
      if (isError(r)) throw r.error;
      return r.rows.map((x) => x['QUERY PLAN']).join('\n');
    };
    expect(
      await plan(`channel_id = '${id}' AND parent_id IS NULL AND seq < 15000 ORDER BY seq DESC`),
    ).toContain('chat_messages_seq_key');
    expect(await plan(`parent_id = '${id}' ORDER BY seq`)).toContain('chat_messages_thread_idx');
    expect(await plan(`channel_id = '${id}' AND change_no > 19990 ORDER BY change_no`)).toContain(
      'chat_messages_changed_idx',
    );
  });
});
