import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { withTenant } from '@plan/database';
import {
  ScannerUnavailableError,
  createClamavScanner,
  createObjectStore,
  finalKey,
  incomingKey,
  type ObjectStore,
} from '@plan/storage';
import {
  eicarTestFile,
  startClamav,
  startSeaweedFs,
  type TestObjectStore,
  type TestScanner,
} from '@plan/storage/testing';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { FILE_SCAN_EVENT, createFileScanHandler } from './handlers/file-scan.js';
import { createHarness, type Harness } from './testing/harness.js';
import { startWorker } from './runtime.js';
import { silentLogger } from './logger.js';
import './testing/provided.js';

// Task 2.7: the real worker pipeline (outbox -> queue -> file-scan handler) as plan_worker,
// with a real SeaweedFS and ClamAV.

let h: Harness;
let s3: TestObjectStore;
let av: TestScanner;
let store: ObjectStore;

const policy = {
  maxBytes: 1024 * 1024,
  allowedMimeTypes: ['image/png', 'text/plain'],
  maxPendingPerMember: 10,
};
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(30, 2),
]);
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

beforeAll(async () => {
  [s3, av] = await Promise.all([startSeaweedFs(), startClamav()]);
  h = await createHarness(inject('infra'));
  store = createObjectStore(s3.config);
});
// Every worker started here is stopped after its test: a leaked worker (with another test's scanner) would claim
// later tests' events from the shared outbox.
const started: Awaited<ReturnType<typeof startWorker>>[] = [];
const launch: typeof startWorker = async (...args) => {
  const rt = await startWorker(...args);
  started.push(rt);
  return rt;
};
afterEach(async () => {
  await Promise.all(started.splice(0).map((r) => r.stop()));
  await h.stopAll();
});
afterAll(async () => {
  await h?.close();
  await Promise.all([s3?.stop(), av?.stop()]);
});

async function seedFile(orgId: string, bytes: Buffer, mime: string, name: string): Promise<string> {
  const user = await h.factories.user({});
  const m = await h.factories.membership(orgId, user.id);
  const id = randomUUID();
  // RLS applies to every role, including the owner: the seed needs the tenant context.
  await withTenant(
    orgId,
    user.id,
    (tx) => tx.$executeRaw`
    INSERT INTO files (id, organization_id, uploaded_by_membership_id, resource_type, resource_id, file_name, declared_mime,
      detected_mime, size_bytes, sha256, storage_key, status, expires_at, completed_at)
    VALUES (${id}::uuid, ${orgId}::uuid, ${m.id}::uuid, 'probe', ${randomUUID()}::uuid, ${name}, ${mime}, ${mime},
      ${bytes.length}, ${sha(bytes)}, ${finalKey(orgId, id)}, 'uploaded', now() + interval '5 minutes', now())`,
    { db: h.systemDb },
  );
  await store.put(incomingKey(orgId, id), bytes, mime);
  return id;
}
const status = (orgId: string, id: string) =>
  withTenant(orgId, randomUUID(), (tx) => tx.storedFile.findFirstOrThrow({ where: { id } }), {
    db: h.appDb,
  });

describe('file scan through the real worker', () => {
  it('scans clean and infected files delivered by the outbox, as plan_worker', async () => {
    const orgId = await h.newOrg();
    const good = await seedFile(orgId, PNG, 'image/png', 'a.png');
    const bad = await seedFile(orgId, eicarTestFile(), 'text/plain', 'b.txt');
    const rt = await launch(h.config(), {
      logger: silentLogger,
      transport: h.smtp(),
      invitationConfig: h.invitationConfig,
      files: { store, scanner: createClamavScanner(av.config), policy },
    });
    expect(rt.registry.has(FILE_SCAN_EVENT)).toBe(true);
    const e1 = await h.rawEvent(orgId, FILE_SCAN_EVENT, { fileId: good });
    const e2 = await h.rawEvent(orgId, FILE_SCAN_EVENT, { fileId: bad });
    await h.waitForEvent(orgId, e1, (r) => r.dispatchedAt !== null, 60_000);
    await h.waitForEvent(orgId, e2, (r) => r.dispatchedAt !== null, 60_000);
    expect((await status(orgId, good)).status).toBe('clean');
    expect((await store.get(finalKey(orgId, good), 10_000))?.equals(PNG)).toBe(true);
    const infected = await status(orgId, bad);
    expect(infected.status).toBe('quarantined');
    expect(infected.scanSignature).toMatch(/EICAR/i);
    expect(await store.head(finalKey(orgId, bad))).toBeNull();
    expect(await store.head(incomingKey(orgId, bad))).toBeNull();
  });

  it('a scanner outage retries the event and leaves the file unusable; it is scanned once the scanner is back', async () => {
    const orgId = await h.newOrg();
    const id = await seedFile(orgId, PNG, 'image/png', 'c.png');
    const real = createClamavScanner(av.config);
    let up = false;
    const scanner = {
      ping: () => real.ping(),
      scan: (b: Buffer) =>
        up
          ? real.scan(b)
          : Promise.reject(new ScannerUnavailableError('virus scanner unreachable')),
    };
    await launch(h.config({ JOB_MAX_ATTEMPTS: '50' }), {
      logger: silentLogger,
      transport: h.smtp(),
      invitationConfig: h.invitationConfig,
      // a short, explicit request timeout: a stalled object-store call fails (and is retried) instead of holding the lease
      files: {
        store: createObjectStore({ ...s3.config, requestTimeoutMs: 5000 }),
        scanner,
        policy,
      },
    });
    const ev = await h.rawEvent(orgId, FILE_SCAN_EVENT, { fileId: id });
    const failed = await h.waitForEvent(orgId, ev, (r) => r.lastError !== null, 30_000);
    expect(failed.lastError).toMatch(/scanner/i);
    expect(failed.dispatchedAt).toBeNull();
    await h.waitForEvent(orgId, ev, (r) => r.attempts >= 2, 30_000);
    expect((await status(orgId, id)).status).toBe('uploaded');
    up = true;
    await h.waitForEvent(orgId, ev, (r) => r.dispatchedAt !== null, 60_000);
    expect((await status(orgId, id)).status).toBe('clean');
  });

  it('a malformed or unknown file event is dead-lettered, never retried forever', async () => {
    const orgId = await h.newOrg();
    await launch(h.config(), {
      logger: silentLogger,
      transport: h.smtp(),
      invitationConfig: h.invitationConfig,
      files: { store, scanner: createClamavScanner(av.config), policy },
    });
    const bad1 = await h.rawEvent(orgId, FILE_SCAN_EVENT, { fileId: 'nope' });
    const bad2 = await h.rawEvent(orgId, FILE_SCAN_EVENT, { fileId: randomUUID() });
    for (const e of [bad1, bad2])
      await h.waitForEvent(orgId, e, (r) => r.deadLetteredAt !== null, 30_000);
  });

  it("tenant isolation: an event of organization B naming a file of organization A reads, scans and changes nothing of A's", async () => {
    const orgA = await h.newOrg();
    const orgB = await h.newOrg();
    const foreign = await seedFile(orgA, PNG, 'image/png', 'secret.png');
    let scans = 0;
    const real = createClamavScanner(av.config);
    await launch(h.config(), {
      logger: silentLogger,
      transport: h.smtp(),
      invitationConfig: h.invitationConfig,
      files: {
        store,
        scanner: {
          ping: () => real.ping(),
          scan: (b: Buffer) => (scans++, real.scan(b)),
        },
        policy,
      },
    });
    const ev = await h.rawEvent(orgB, FILE_SCAN_EVENT, { fileId: foreign });
    await h.waitForEvent(orgB, ev, (r) => r.deadLetteredAt !== null, 30_000);
    expect(scans).toBe(0); // the bytes of the other tenant were never even fetched for scanning
    expect((await status(orgA, foreign)).status).toBe('uploaded'); // untouched
    expect(await store.head(incomingKey(orgA, foreign))).not.toBeNull();
    expect(await store.head(finalKey(orgA, foreign))).toBeNull();
    expect(await store.head(finalKey(orgB, foreign))).toBeNull();
  });

  it('createFileScanHandler registers exactly the scan event', () => {
    const handler = createFileScanHandler({
      db: h.workerDb,
      store,
      scanner: createClamavScanner(av.config),
      policy,
    });
    expect(handler.eventTypes).toEqual([FILE_SCAN_EVENT]);
  });
});
