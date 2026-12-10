import { afterEach, describe, expect, it, vi } from 'vitest';
import { withSystem, withTenant, withUser } from './tenant.js';
import { getDb, closeDb } from './client.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';

function fakeDb() {
  const calls: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ sql: strings.join('?'), values });
      return [];
    }),
  };
  const db = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  return { db, tx, calls };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await closeDb();
});

describe('withTenant', () => {
  it('issues set_config(.., true) for org and user inside the transaction, then runs fn', async () => {
    const { db, tx, calls } = fakeDb();
    const result = await withTenant(
      ORG,
      USER,
      async (t) => (t === (tx as unknown) ? 'ok' : 'bad'),
      {
        db: db as never,
      },
    );
    expect(result).toBe('ok');
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(calls.map((c) => c.sql)).toEqual([
      "SELECT set_config('app.org_id', ?, true)",
      "SELECT set_config('app.user_id', ?, true)",
    ]);
    expect(calls.map((c) => c.values)).toEqual([[ORG], [USER]]);
  });

  it('never opens a transaction for an invalid org id', async () => {
    const { db } = fakeDb();
    await expect(withTenant('nope', USER, async () => 1, { db: db as never })).rejects.toThrow(
      /orgId/,
    );
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('never runs fn when the context statements fail', async () => {
    const { db, tx } = fakeDb();
    tx.$queryRaw.mockRejectedValueOnce(new Error('boom'));
    const fn = vi.fn();
    await expect(withTenant(ORG, USER, fn, { db: db as never })).rejects.toThrow('boom');
    expect(fn).not.toHaveBeenCalled();
  });

  it('passes timeout options through to the transaction', async () => {
    const { db } = fakeDb();
    await withTenant(ORG, USER, async () => 1, { db: db as never, timeoutMs: 1234, maxWaitMs: 99 });
    expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      timeout: 1234,
      maxWait: 99,
    });
  });
});

describe('withUser', () => {
  it('sets only app.user_id', async () => {
    const { db, calls } = fakeDb();
    await withUser(USER, async () => 1, { db: db as never });
    expect(calls.map((c) => c.sql)).toEqual(["SELECT set_config('app.user_id', ?, true)"]);
  });
});

describe('configuration', () => {
  it('getDb requires DATABASE_URL', () => {
    vi.stubEnv('DATABASE_URL', '');
    expect(() => getDb()).toThrow(/DATABASE_URL/);
  });

  it('withSystem requires DATABASE_MIGRATION_URL', async () => {
    vi.stubEnv('DATABASE_MIGRATION_URL', '');
    await expect(withSystem(async () => 1)).rejects.toThrow(/DATABASE_MIGRATION_URL/);
  });
});
