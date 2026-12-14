/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto';
import { createObjectStore, finalKey, type ObjectStore } from '@plan/storage';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signPayload } from '../../apps/api/src/modules/automation/hmac.js';
import { processExportJob } from '../../apps/worker/src/reports/export-job.js';
import { silentLogger } from '../../apps/worker/src/logger.js';
import { seedOrgA, type Seeded } from './support/seed.js';
import { bootWorld, type World } from './support/world.js';

/**
 * Spec p.17 "exports" and p.14 "search recheck": signed download URLs (files and report exports) for another tenant,
 * tampered and expired; the knowledge search; incoming automation webhooks addressed across tenants.
 */
let w: World;
let seeded: Seeded;
let store: ObjectStore;
const v1 = (p: string): string => `/api/v1/${p}`;

beforeAll(async () => {
  w = await bootWorld();
  seeded = await seedOrgA(w);
  store = createObjectStore(w.infra.storage);
});
afterAll(async () => {
  await w?.close();
});

/** Flips one character of the signature (and nothing else). */
function tamperSignature(url: string): string {
  const u = new URL(url);
  const sig = u.searchParams.get('X-Amz-Signature')!;
  u.searchParams.set('X-Amz-Signature', `${sig[0] === 'a' ? 'b' : 'a'}${sig.slice(1)}`);
  return u.toString();
}

describe('file download URLs', () => {
  let fileId: string;
  let url: string;

  beforeAll(async () => {
    fileId = seeded.ids.file_project!;
    // The scan worker writes the final object from the bytes it scanned; put it there the same way.
    await store.put(finalKey(w.fx.orgA.id, fileId), Buffer.from('org a secret'), 'text/plain');
    const res = await w.ownerA().get(v1(`files/${fileId}/download`));
    expect(res.status, res.text).toBe(200);
    url = (res.body as any).url;
  });

  it('positive control: the signed URL serves the file to its organization', async () => {
    const r = await fetch(url);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('org a secret');
  });

  it('the URL names the Org A key only (keys are built from the org id, never from input)', () => {
    expect(new URL(url).pathname).toContain(`/files/${w.fx.orgA.id}/${fileId}`);
  });

  it("Org B's owner and Org A's member without permission get no URL for it", async () => {
    expect((await w.ownerB().get(v1(`files/${fileId}/download`))).status).toBe(404);
    expect([403, 404]).toContain(
      (await w.persona('noPermission').get(v1(`files/${fileId}/download`))).status,
    );
  });

  it('a tampered signature is refused by the object store', async () => {
    expect((await fetch(tamperSignature(url))).status).toBe(403);
  });

  it('a signature re-used for another key is refused', async () => {
    const u = new URL(url);
    u.pathname = u.pathname.replace(w.fx.orgA.id, w.fx.orgB.id);
    expect((await fetch(u.toString())).status).toBe(403);
  });

  it('a stretched lifetime is refused', async () => {
    const u = new URL(url);
    u.searchParams.set('X-Amz-Expires', '604800');
    expect((await fetch(u.toString())).status).toBe(403);
  });

  it('an expired URL is refused', async () => {
    const old = store.presignGet(finalKey(w.fx.orgA.id, fileId), {
      fileName: 'x.txt',
      contentType: 'text/plain',
      now: new Date(Date.now() - 2 * 3600_000),
    });
    expect((await fetch(old.url)).status).toBe(403);
  });
});

describe('report export downloads', () => {
  let exportId: string;
  let url: string;

  beforeAll(async () => {
    const queued = await w.ownerA().post(v1('reports/exports'), {
      type: 'budget_variance',
      from: '2026-01-01',
      to: '2026-12-31',
    });
    expect(queued.status, queued.text).toBe(202);
    exportId = (queued.body as any).id;
    expect(
      await processExportJob(
        { db: w.workerDb, store, logger: silentLogger },
        w.fx.orgA.id,
        exportId,
      ),
    ).toBe('completed');
    const res = await w.ownerA().get(v1(`reports/exports/${exportId}/download`));
    expect(res.status, res.text).toBe(200);
    url = (res.body as any).url;
  });

  it('positive control: the export was produced and downloads for its organization', async () => {
    expect((await fetch(url)).status).toBe(200);
  });

  it("Org B's owner cannot read or download Org A's export", async () => {
    expect((await w.ownerB().get(v1(`reports/exports/${exportId}`))).status).toBe(404);
    expect((await w.ownerB().get(v1(`reports/exports/${exportId}/download`))).status).toBe(404);
  });

  it("Org B's own export list and status never show Org A's export", async () => {
    const list = await w.ownerB().get(v1('reports/exports'));
    expect(list.text).not.toContain(exportId);
  });

  it('tampered and re-keyed URLs are refused', async () => {
    expect((await fetch(tamperSignature(url))).status).toBe(403);
    const u = new URL(url);
    u.pathname = u.pathname.replace(w.fx.orgA.id, w.fx.orgB.id);
    expect((await fetch(u.toString())).status).toBe(403);
  });

  it('a worker job replayed for Org B with the Org A export id renders nothing', async () => {
    const outcome = await processExportJob(
      { db: w.workerDb, store, logger: silentLogger },
      w.fx.orgB.id,
      exportId,
    );
    expect(outcome).toBe('skipped');
    expect(await store.head(`exports/${w.fx.orgB.id}/${exportId}`)).toBeNull();
  });
});

describe('search re-checks the tenant (spec p.14)', () => {
  it("a term unique to Org A's document is found in Org A and nowhere else", async () => {
    const term = `zq${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const doc = await w.ownerA().post(v1('knowledge/documents'), {
      title: `Secret ${term}`,
      body: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: term }] }],
      },
    });
    expect(doc.status, doc.text).toBe(201);
    const docId = (doc.body as any).id;
    const own = await w.ownerA().get(v1('knowledge/search'), { query: { q: term } });
    expect(own.status, own.text).toBe(200);
    expect(own.text, 'positive control').toContain(docId);
    const foreign = await w.ownerB().get(v1('knowledge/search'), { query: { q: term } });
    expect(foreign.text).not.toContain(docId);
    expect(foreign.text).not.toContain(term);
    const claimed = await w
      .persona('foreignMember')
      .get(v1('knowledge/search'), { query: { q: term } });
    expect(claimed.status).toBe(403);
  });
});

describe('incoming automation webhooks', () => {
  it("Org B's hook secret cannot deliver to Org A's hook; a correct delivery stays in its organization", async () => {
    const created = await w.ownerB().post(v1('automation/hooks'), { name: 'B hook' });
    expect(created.status, created.text).toBe(201);
    const { hook, secret } = created.body as any;
    const hookA = seeded.ids.hook!;
    const deliver = async (hookId: string, key: string) => {
      const body = JSON.stringify({ probe: true });
      const ts = Math.floor(Date.now() / 1000);
      const delivery = randomUUID();
      return fetch(`${w.api.baseUrl}/api/v1/webhooks/automation/${hookId}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-plan-timestamp': String(ts),
          'x-plan-delivery': delivery,
          'x-plan-signature': signPayload(key, ts, delivery, body),
        },
        body,
      });
    };
    expect((await deliver(hookA, secret)).status).toBe(404);
    expect((await deliver(hook.id, secret)).status).toBe(202);
    const receipts = await w.inOrg(w.fx.orgA.id, (tx) => tx.webhookReceipt.count());
    expect(receipts).toBe(0);
  });
});
