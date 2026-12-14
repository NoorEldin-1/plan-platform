import { setTenantContext, withSystem, type PrismaClient, type Tx } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { DailySummaryJob } from './jobs/daily-summary.js';
import { silentLogger } from './logger.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// Fix wave 2 (task C): the daily summary is sent at the organization's own "daily summary hour" on its own clock,
// once per local day, to the people who have something to look at, and never across tenants.

let h: Harness;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const job = (now: Date) =>
  new DailySummaryJob({
    db: h.workerDb,
    logger: silentLogger,
    options: { intervalMs: 60_000, batchSize: 500 },
    clock: () => now,
  });

interface World {
  orgId: string;
  busy: string; // user id: has a task due today, one overdue and one blocked
  idle: string; // user id: nothing open
  sys: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
}

async function world(options: { timeZone?: string; digestHour?: number } = {}): Promise<World> {
  const f = h.factories;
  const orgId = await h.newOrg();
  const sys: World['sys'] = (fn) => withSystem(fn, { db: h.systemDb, context: { orgId } });
  if (options.timeZone)
    await sys(
      (tx) =>
        tx.$executeRaw`UPDATE organizations SET time_zone = ${options.timeZone} WHERE id = ${orgId}::uuid`,
    );
  if (options.digestHour !== undefined)
    await sys(
      (tx) =>
        tx.$executeRaw`INSERT INTO tenant_settings (organization_id, notification_digest_hour) VALUES (${orgId}::uuid, ${options.digestHour}::smallint)`,
    );
  const busyUser = await f.user({ displayName: 'Busy' });
  const idleUser = await f.user({ displayName: 'Idle' });
  const busy = (await f.membership(orgId, busyUser.id)).id;
  await f.membership(orgId, idleUser.id);
  const project = (
    await sys(
      (tx) => tx.$queryRaw<{ id: string }[]>`
        INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id)
        VALUES (${orgId}::uuid, 'DS', 'Summary', ${busy}::uuid, '2026-01-01', '2028-06-30', 'active', 'org', ${busy}::uuid)
        RETURNING id::text AS id`,
    )
  )[0]!.id;
  const task = async (status: string, due: string | null): Promise<void> => {
    await sys(async (tx) => {
      const r = await tx.$queryRaw<{ id: string }[]>`
        WITH c AS (
          INSERT INTO project_task_counters (organization_id, project_id, last_number)
          VALUES (${orgId}::uuid, ${project}::uuid, 1)
          ON CONFLICT (organization_id, project_id) DO UPDATE SET last_number = project_task_counters.last_number + 1
          RETURNING last_number
        )
        INSERT INTO tasks (organization_id, project_id, number, code, title, status, priority, created_by_membership_id, due_date)
        SELECT ${orgId}::uuid, ${project}::uuid, c.last_number, 'DS-' || c.last_number, 'Task', ${status}::task_status, 'normal', ${busy}::uuid, ${due}::date FROM c
        RETURNING id::text AS id`;
      await tx.$executeRaw`
        INSERT INTO task_assignees (organization_id, project_id, task_id, membership_id)
        VALUES (${orgId}::uuid, ${project}::uuid, ${r[0]!.id}::uuid, ${busy}::uuid)`;
    });
  };
  await task('in_progress', '2027-04-01'); // due on the test day (UTC)
  await task('todo', '2027-03-20'); // overdue
  await task('blocked', null);
  await task('completed', '2027-03-01'); // done: never counted
  return { orgId, busy: busyUser.id, idle: idleUser.id, sys };
}

const inbox = (db: PrismaClient, orgId: string, userId: string) =>
  db.$transaction(async (tx) => {
    await setTenantContext(tx, { orgId, userId });
    return tx.notification.findMany({ where: { eventType: 'digest.daily' } });
  });

describe('DailySummaryJob', () => {
  it('waits for the organization hour, then tells people with work once a day', async () => {
    const w = await world(); // UTC, default hour 8
    await job(new Date('2027-04-01T07:30:00Z')).tick();
    expect(await inbox(h.systemDb, w.orgId, w.busy)).toHaveLength(0);

    const at = new Date('2027-04-01T08:05:00Z');
    await job(at).tick();
    const mine = await inbox(h.systemDb, w.orgId, w.busy);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      category: 'deadline',
      link: '/me/tasks',
      dedupKey: 'daily-summary:2027-04-01',
      data: { date: '2027-04-01', dueToday: 1, overdue: 1, blocked: 1 },
    });
    expect((mine[0]!.body as { en: string }).en).toBe('1 task due today, 1 overdue, 1 blocked');
    // Nothing open: nothing sent.
    expect(await inbox(h.systemDb, w.orgId, w.idle)).toHaveLength(0);

    // Once per local day, however often the worker scans.
    await job(new Date('2027-04-01T15:00:00Z')).tick();
    expect(await inbox(h.systemDb, w.orgId, w.busy)).toHaveLength(1);
    const ledger = await w.sys(
      (tx) =>
        tx.$queryRaw<
          { local_date: Date; recipients: number }[]
        >`SELECT local_date, recipients FROM daily_summary_runs`,
    );
    expect(ledger).toHaveLength(1);
    expect(ledger[0]!.recipients).toBe(1);

    // The next local day it runs again.
    await job(new Date('2027-04-02T08:10:00Z')).tick();
    expect(await inbox(h.systemDb, w.orgId, w.busy)).toHaveLength(2);
  });

  it('follows the organization setting and time zone, not the server clock', async () => {
    const tokyo = await world({ timeZone: 'Asia/Tokyo', digestHour: 9 });
    const newYork = await world({ timeZone: 'America/New_York', digestHour: 21 });
    // 00:30 UTC is 09:30 in Tokyo and 20:30 (EDT, the evening before) in New York: before its 21:00 hour.
    await job(new Date('2027-04-01T00:30:00Z')).tick();
    expect(await inbox(h.systemDb, tokyo.orgId, tokyo.busy)).toHaveLength(1);
    expect(await inbox(h.systemDb, newYork.orgId, newYork.busy)).toHaveLength(0);
    // 01:30 UTC is 21:30 in New York: its summary hour has come.
    await job(new Date('2027-04-01T01:30:00Z')).tick();
    expect(await inbox(h.systemDb, newYork.orgId, newYork.busy)).toHaveLength(1);
  });

  it('honours the recipient preference for the category', async () => {
    const w = await world();
    // A preference belongs to its user: written in that user's own context (owner_only policy).
    await h.systemDb.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId: w.orgId, userId: w.busy });
      await tx.$executeRaw`INSERT INTO notification_preferences (organization_id, user_id, category, channel, enabled) VALUES (${w.orgId}::uuid, ${w.busy}::uuid, 'deadline', 'in_app', false)`;
    });
    await job(new Date('2027-04-01T09:00:00Z')).tick();
    expect(await inbox(h.systemDb, w.orgId, w.busy)).toHaveLength(0);
  });

  it('never reads or writes across tenants', async () => {
    const a = await world();
    const b = await world();
    await job(new Date('2027-04-01T09:00:00Z')).tick();
    // Each organization notified only its own person, and a recipient cannot see the other tenant's inbox.
    expect(await inbox(h.systemDb, a.orgId, a.busy)).toHaveLength(1);
    expect(await inbox(h.systemDb, a.orgId, b.busy)).toHaveLength(0);
    expect(await inbox(h.systemDb, b.orgId, a.busy)).toHaveLength(0);
    // The worker, inside tenant A, sees only A's ledger row and cannot write one for B.
    const seen = await h.workerDb.$transaction(async (tx) => {
      await setTenantContext(tx, { orgId: a.orgId });
      return tx.$queryRaw<
        { organization_id: string }[]
      >`SELECT organization_id::text FROM daily_summary_runs`;
    });
    expect(seen.every((r) => r.organization_id === a.orgId)).toBe(true);
    await expect(
      h.workerDb.$transaction(async (tx) => {
        await setTenantContext(tx, { orgId: a.orgId });
        await tx.$executeRaw`INSERT INTO daily_summary_runs (organization_id, local_date) VALUES (${b.orgId}::uuid, '2030-01-01')`;
      }),
    ).rejects.toThrow();
  });

  it('the worker role reaches the discovery only through the function, and the API role not at all', async () => {
    await expect(
      h.workerDb.$queryRaw`SELECT * FROM plan_daily_summary_due(now(), 0::int)`,
    ).rejects.toThrow(/p_limit must be between 1 and 500/);
    await expect(
      h.appDb.$queryRaw`SELECT * FROM plan_daily_summary_due(now(), 10::int)`,
    ).rejects.toThrow(/permission denied/i);
  });
});
