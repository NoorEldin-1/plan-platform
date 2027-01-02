import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  createOrgFixture,
  createPermission,
  makePool,
  type OrgFixture,
} from './testing/harness.js';
import './testing/provided.js';

// Secrets that went through the assistant before it lost these tools: the migration removes the values from the
// conversation, the prepared action and the recorded prompt. Runs in a transaction that is rolled back.

const urls = inject('pgUrls');
const sql = readFileSync(
  join(
    import.meta.dirname,
    '../prisma/migrations/20270102000100_scrub_revealed_credentials/migration.sql',
  ),
  'utf8',
);
const SECRET = 'Made-Up "Value" 42';
let su: pg.Pool;
let app: pg.Pool;
let A: OrgFixture;

beforeAll(async () => {
  su = makePool(urls.superuser, 1);
  app = makePool(urls.app, 1);
  const migrator = makePool(urls.migrator, 1);
  const perm = await createPermission(migrator);
  await migrator.end();
  A = await createOrgFixture(app, 'scrub', perm);
});
afterAll(async () => {
  await Promise.all([su.end(), app.end()]);
});

describe('migration scrub_revealed_credentials', () => {
  it('removes the stored secret everywhere and touches nothing else', async () => {
    const c = await su.connect();
    try {
      await c.query('BEGIN');
      const userId = (
        await c.query<{ user_id: string }>('SELECT user_id FROM memberships WHERE id = $1', [
          A.membershipId,
        ])
      ).rows[0]!.user_id;
      const conversation = async () => {
        const id = randomUUID();
        await c.query(
          `INSERT INTO ai_conversations (id, organization_id, user_id, title) VALUES ($1, $2, $3, 'T')`,
          [id, A.orgId, userId],
        );
        return id;
      };
      const message = (conv: string, role: string, content: unknown, tool: string | null = null) =>
        c.query(
          `INSERT INTO ai_conversation_messages (organization_id, conversation_id, user_id, role, content, tool_name)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [A.orgId, conv, userId, role, JSON.stringify(content), tool],
        );
      const action = (conv: string, tool: string, args: unknown, result: unknown) =>
        c.query(
          `INSERT INTO ai_pending_actions (organization_id, conversation_id, user_id, tool, args, summary, status,
                                           result, expires_at, decided_at)
           VALUES ($1, $2, $3, $4, $5, 'S', 'confirmed', $6, now() + interval '1 hour', now())`,
          [A.orgId, conv, userId, tool, JSON.stringify(args), JSON.stringify(result)],
        );
      const usage = (prompt: string, purpose = 'assistant.agent') =>
        c.query(
          `INSERT INTO ai_usage (organization_id, actor_user_id, purpose, permitted_action, kind, provider, model,
                                 status, outcome, reserved_tokens, prompt, output, settled_at, created_at)
           VALUES ($1, $2, $3, 'read', 'chat', 'mock', 'm', 'settled', 'success', 1, $4, 'out', now(), now())`,
          [A.orgId, userId, purpose, prompt],
        );

      const leaked = await conversation();
      await message(leaked, 'user', { text: `store ${SECRET} please` });
      await message(leaked, 'assistant', {
        text: null,
        toolCalls: [
          {
            id: '1',
            name: 'call_tool',
            arguments: {
              name: 'create_environment_credential',
              args: { label: 'QA', secret: SECRET },
            },
          },
          { id: '2', name: 'get_task', arguments: { id: 'kept' } },
        ],
      });
      await message(
        leaked,
        'tool',
        { kind: 'action', actionId: randomUUID(), status: 'confirmed', text: `Result: ${SECRET}` },
        'reveal_environment_credential',
      );
      await message(leaked, 'assistant', { text: `The password is ${SECRET}.` });
      await action(leaked, 'create_environment_credential', { label: 'QA', secret: SECRET }, null);
      await action(
        leaked,
        'reveal_environment_credential',
        { id: 'x' },
        { data: { secret: SECRET } },
      );
      await usage(`prompt with ${SECRET}`);
      await usage('another feature', 'knowledge.answer');

      const clean = await conversation();
      await message(clean, 'user', { text: 'an ordinary question' });
      await action(clean, 'create_task', { title: 'Kept' }, { data: { id: 'kept-id' } });

      await c.query('SET LOCAL ROLE plan_migrator');
      await c.query(sql);
      await c.query('RESET ROLE');

      const all = async (table: string) =>
        (
          await c.query<{ row: Record<string, unknown> }>(
            `SELECT to_jsonb(t) AS row FROM ${table} t WHERE organization_id = $1`,
            [A.orgId],
          )
        ).rows.map((r) => r.row);
      const messages = await all('ai_conversation_messages');
      const actions = await all('ai_pending_actions');
      const ledger = await all('ai_usage');
      const escaped = JSON.stringify(SECRET).slice(1, -1);
      for (const rows of [messages, actions, ledger])
        expect(JSON.stringify(rows)).not.toContain(escaped);

      const texts = messages.map((m) => (m.content as { text: string | null }).text);
      expect(texts).toContain('store [hidden] please');
      expect(texts).toContain('The password is [hidden].');
      expect(texts).toContain('an ordinary question');
      const called = messages.find((m) => 'toolCalls' in (m.content as object))!.content;
      expect(called).toMatchObject({
        toolCalls: [
          { arguments: { name: 'create_environment_credential', args: { label: 'QA' } } },
          { id: '2', name: 'get_task', arguments: { id: 'kept' } },
        ],
      });
      expect(actions.find((a) => a.tool === 'create_task')).toMatchObject({
        args: { title: 'Kept' },
        result: { data: { id: 'kept-id' } },
      });
      expect(ledger.find((u) => u.purpose === 'assistant.agent')).toMatchObject({
        prompt: null,
        output: null,
      });
      expect(ledger.find((u) => u.purpose === 'knowledge.answer')?.prompt).toBe('another feature');
      const left = await c.query(`SELECT 1 FROM pg_policies WHERE policyname = 'credential_scrub'`);
      expect(left.rowCount).toBe(0);
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });
});
