import { randomUUID } from 'node:crypto';
import { withSystem, type Tx } from '@plan/database';
import { exportKey, finalKey, incomingKey } from '@plan/storage';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { FileRetentionJob } from './file-retention/file-retention.js';
import { silentLogger } from './logger.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// Files nobody can open any more leave the object store: deleted ones after the grace period, abandoned uploads after a
// day, exports at their expiry. Legal holds win, the rows stay, and a storage failure loses nothing.

let h: Harness;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

const NOW = new Date('2027-03-15T12:00:00Z');
const hoursAgo = (n: number) => new Date(NOW.getTime() - n * 3_600_000);
const daysAgo = (n: number) => hoursAgo(n * 24);

interface FileSeed {
  type?: string;
  target?: string;
  by?: string;
  status?: 'clean' | 'pending';
  deletedAt?: Date | null;
  expiresAt?: Date;
}

async function world() {
  const orgId = await h.newOrg();
  const annUser = await h.factories.user({ displayName: 'Ann' });
  const bobUser = await h.factories.user({ displayName: 'Bob' });
  const ann = (await h.factories.membership(orgId, annUser.id)).id;
  const bob = (await h.factories.membership(orgId, bobUser.id)).id;
  const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    withSystem(fn, { db: h.systemDb, context: { orgId } });
  let n = 0;
  const project = () =>
    sys(
      async (tx) =>
        (
          await tx.$queryRaw<{ id: string }[]>`
            INSERT INTO projects (organization_id, code, title, owner_membership_id, start_date, target_date, status, visibility, created_by_membership_id, currency, budget)
            VALUES (${orgId}::uuid, ${`R${++n}`}, 'Retention', ${ann}::uuid, '2026-01-01', '2027-12-31', 'active', 'org', ${ann}::uuid, 'USD', 1000.00)
            RETURNING id::text AS id`
        )[0]!.id,
    );
  const deliverable = (projectId: string) =>
    sys(
      async (tx) =>
        (
          await tx.deliverable.create({
            data: { organizationId: orgId, projectId, name: 'Brand guide' },
          })
        ).id,
    );
  const p1 = await project();
  const file = async (seed: FileSeed = {}): Promise<string> => {
    const id = randomUUID();
    const clean = (seed.status ?? 'clean') === 'clean';
    const deletedAt = seed.deletedAt ?? null;
    await sys(
      (tx) => tx.$executeRaw`
        INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name,
          declared_mime, detected_mime, size_bytes, sha256, storage_key, status, expires_at, completed_at, scanned_at,
          deleted_at, deleted_by_membership_id)
        VALUES (${id}::uuid, ${orgId}::uuid, ${seed.by ?? ann}::uuid, ${seed.type ?? 'project'},
          ${seed.target ?? p1}::uuid, 'a.png', 'image/png', ${clean ? 'image/png' : null}, 10, ${'a'.repeat(64)},
          ${finalKey(orgId, id)}, ${clean ? 'clean' : 'pending'}, ${seed.expiresAt ?? daysAgo(90)},
          ${clean ? daysAgo(90) : null}, ${clean ? daysAgo(90) : null}, ${deletedAt},
          ${deletedAt ? ann : null}::uuid)`,
    );
    return id;
  };
  const row = (id: string) => sys((tx) => tx.storedFile.findUniqueOrThrow({ where: { id } }));
  const hold = (scope: 'user' | 'project', id: string) =>
    sys((tx) =>
      tx.legalHold.create({
        data: {
          organizationId: orgId,
          scope,
          ...(scope === 'user' ? { userId: id } : { projectId: id }),
          reason: 'Court case',
          placedByMembershipId: ann,
        },
      }),
    );
  return { orgId, ann, bob, bobUserId: bobUser.id, p1, sys, project, deliverable, file, row, hold };
}

/** Runs one scan and gives back the keys of one organization that were deleted. */
async function scan(
  orgId: string,
  over: { objects?: number; remove?: (key: string) => Promise<void> } = {},
) {
  const keys: string[] = [];
  const job = new FileRetentionJob({
    db: h.workerDb,
    logger: silentLogger,
    store: {
      delete: async (key) => {
        await over.remove?.(key);
        if (key.includes(orgId)) keys.push(key);
      },
    },
    options: {
      intervalMs: 60_000,
      batchSize: 500,
      objects: over.objects ?? 50,
      purgeAfterDays: 30,
    },
    clock: () => NOW,
  });
  const result = await job.tick();
  return { keys: keys.sort(), result };
}

describe('file retention', () => {
  it('purges deleted files after grace, keeps the row, and writes it in the audit log', async () => {
    const w = await world();
    const old = await w.file({ deletedAt: daysAgo(31) });
    const version = await w.file({
      type: 'deliverable',
      target: await w.deliverable(w.p1),
      deletedAt: daysAgo(40),
    });
    const recent = await w.file({ deletedAt: daysAgo(29) });
    const alive = await w.file();

    const { keys } = await scan(w.orgId);
    expect(keys).toEqual(
      [old, version].flatMap((id) => [finalKey(w.orgId, id), incomingKey(w.orgId, id)]).sort(),
    );
    expect((await w.row(old)).purgedAt).toEqual(NOW);
    expect((await w.row(version)).purgedAt).toEqual(NOW);
    expect((await w.row(recent)).purgedAt).toBeNull();
    expect((await w.row(alive)).purgedAt).toBeNull();
    const audit = await w.sys((tx) =>
      tx.auditLog.findMany({ where: { organizationId: w.orgId, operation: 'file.purge' } }),
    );
    expect(audit.map((a) => a.resourceId).sort()).toEqual([old, version].sort());
    expect(audit[0]!.summary).toMatchObject({ projectId: w.p1, afterDays: 30 });

    expect((await scan(w.orgId)).keys).toEqual([]); // once is enough
  });

  it('skips files under legal hold: of the project, of a deliverable in it, of the person', async () => {
    const w = await world();
    const held = await w.project();
    const files = [
      await w.file({ target: held, deletedAt: daysAgo(60) }),
      await w.file({ type: 'project_studio', target: held, deletedAt: daysAgo(60) }),
      await w.file({
        type: 'deliverable',
        target: await w.deliverable(held),
        deletedAt: daysAgo(60),
      }),
      await w.file({ by: w.bob, deletedAt: daysAgo(60) }),
    ];
    const free = await w.file({ deletedAt: daysAgo(60) });
    const projectHold = await w.hold('project', held);
    await w.hold('user', w.bobUserId);

    const { keys } = await scan(w.orgId, { objects: 1 }); // held files never use up the batch
    expect(keys).toEqual([finalKey(w.orgId, free), incomingKey(w.orgId, free)].sort());
    for (const id of files) expect((await w.row(id)).purgedAt).toBeNull();

    await w.sys((tx) =>
      tx.legalHold.update({
        where: { id: projectHold.id },
        data: {
          status: 'released',
          releasedAt: NOW,
          releasedByMembershipId: w.ann,
          releaseReason: 'Case closed',
        },
      }),
    );
    await scan(w.orgId);
    expect((await w.row(files[0]!)).purgedAt).toEqual(NOW);
    expect((await w.row(files[3]!)).purgedAt).toBeNull();
  });

  it('keeps a deleted file whose project cannot be told', async () => {
    const w = await world();
    const lost = await w.file({
      type: 'deliverable',
      target: randomUUID(),
      deletedAt: daysAgo(60),
    });
    const unknown = await w.file({ type: 'probe', deletedAt: daysAgo(60) });
    expect((await scan(w.orgId)).keys).toEqual([]);
    for (const id of [lost, unknown]) expect((await w.row(id)).purgedAt).toBeNull();
  });

  it('removes incoming objects of expired intents a day after their link expired', async () => {
    const w = await world();
    const abandoned = await w.file({ status: 'pending', expiresAt: hoursAgo(25) });
    const today = await w.file({ status: 'pending', expiresAt: hoursAgo(23) });
    expect((await scan(w.orgId)).keys).toEqual([incomingKey(w.orgId, abandoned)]);
    expect(await w.row(abandoned)).toMatchObject({
      status: 'rejected',
      rejectReason: 'upload_expired',
      purgedAt: NOW,
    });
    expect((await w.row(today)).status).toBe('pending');
  });

  it('deletes export objects after expiry and clears their key', async () => {
    const w = await world();
    const make = async (expiresAt: Date) => {
      const id = randomUUID();
      await w.sys(
        (tx) => tx.$executeRaw`
          INSERT INTO export_jobs (id, organization_id, requested_by_membership_id, report_type, format, params, status,
                                   storage_key, file_name, size_bytes, sha256, completed_at, expires_at)
          VALUES (${id}::uuid, ${w.orgId}::uuid, ${w.ann}::uuid, 'projects_overview', 'csv', '{}'::jsonb, 'completed',
                  ${exportKey(w.orgId, id)}, 'a.csv', 1, 'x', ${daysAgo(8)}, ${expiresAt})`,
      );
      return id;
    };
    const expired = await make(hoursAgo(1));
    const valid = await make(new Date(NOW.getTime() + 3_600_000));
    expect((await scan(w.orgId)).keys).toEqual([exportKey(w.orgId, expired)]);
    const get = (id: string) => w.sys((tx) => tx.exportJob.findUniqueOrThrow({ where: { id } }));
    expect(await get(expired)).toMatchObject({
      status: 'completed',
      storageKey: null,
      purgedAt: NOW,
    });
    expect((await get(valid)).storageKey).toBe(exportKey(w.orgId, valid));
  });

  it('a storage failure rolls the marks back; the next scan finishes the work, in batches', async () => {
    const w = await world();
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(await w.file({ deletedAt: daysAgo(40 + i) }));
    const failing = await scan(w.orgId, {
      remove: (key) =>
        key.includes(w.orgId) ? Promise.reject(new Error('store down')) : Promise.resolve(),
    });
    expect(failing.result.failed).toBe(1);
    for (const id of ids) expect((await w.row(id)).purgedAt).toBeNull();
    const { keys } = await scan(w.orgId, { objects: 2 });
    expect(keys).toHaveLength(10);
  });
});
