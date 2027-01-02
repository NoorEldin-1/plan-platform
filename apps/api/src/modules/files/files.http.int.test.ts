import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { createDb, setTenantContext, type PrismaClient, type Tx } from '@plan/database';
import {
  createClamavScanner,
  createObjectStore,
  finalKey,
  incomingKey,
  processScan,
  type ObjectStore,
  type ScanRepository,
  type Scanner,
} from '@plan/storage';
import {
  eicarTestFile,
  startClamav,
  startSeaweedFs,
  type TestObjectStore,
  type TestScanner,
} from '@plan/storage/testing';
import { expectUnauthorized, type ActingClient } from '@plan/testing';
import { moveProject } from '../../testing/move-project.js';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { bootOrgAccess, type OrgAccessHarness } from '../../testing/org-access-harness.js';
import { CompletionSlots } from './completion-slots.js';
import { FileAuthorizerRegistry } from './files.authorizers.js';

// Task 2.7: the files API against the real module stack, a real PostgreSQL (RLS enforced), a real SeaweedFS
// (S3) and a real ClamAV. The scan step is the real `processScan` over the plan_worker database role.

const SIGNED_URL_TTL = 5;
const MAX_BYTES = 1024 * 1024;
const MAX_PENDING = 6;

let h: OrgAccessHarness;
let s3: TestObjectStore;
let av: TestScanner;
let store: ObjectStore;
let scanner: Scanner;
let workerDb: PrismaClient;

beforeAll(async () => {
  [s3, av] = await Promise.all([startSeaweedFs(), startClamav()]);
  Object.assign(process.env, {
    S3_ENDPOINT: s3.config.endpoint,
    S3_REGION: s3.config.region,
    S3_BUCKET: s3.config.bucket,
    S3_ACCESS_KEY: s3.config.accessKey,
    S3_SECRET_KEY: s3.config.secretKey,
    S3_SIGNED_URL_TTL_SECONDS: String(SIGNED_URL_TTL),
    UPLOAD_MAX_BYTES: String(MAX_BYTES),
    UPLOAD_MAX_PENDING_PER_MEMBER: String(MAX_PENDING),
    UPLOAD_ALLOWED_MIME_TYPES: 'image/png,image/jpeg,application/pdf,text/plain',
  });
  h = await bootOrgAccess(inject('infra'));
  store = createObjectStore(s3.config);
  scanner = createClamavScanner(av.config);
  workerDb = createDb({
    connectionString: inject('infra').workerUrl,
    max: 3,
    applicationName: 'files-test-worker',
  });
});
afterAll(async () => {
  await h?.close();
  await workerDb?.$disconnect();
  await Promise.all([s3?.stop(), av?.stop()]);
});

// ---- helpers ------------------------------------------------------------------------------------

interface ErrBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}
const errCode = (res: { body: unknown }): string => (res.body as ErrBody).error.code;

interface FileDto {
  id: string;
  status: string;
  usable: boolean;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedByMembershipId: string;
  version: { id: string; versionNo: number } | null;
}
interface Ticket {
  file: FileDto;
  upload: { method: 'PUT'; url: string; headers: Record<string, string>; expiresAt: string };
}
interface Download {
  url: string;
  expiresAt: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}
interface VersionDto {
  id: string;
  versionNo: number;
  note: string | null;
  file: FileDto;
}

const PNG = (n = 40, fill = 1): Buffer =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(n, fill),
  ]);
/** A transaction with only the organization context set (what the worker does; no acting user). */
const withTenant = <T>(
  orgId: string,
  _user: null,
  fn: (tx: Tx) => Promise<T>,
  { db }: { db: PrismaClient },
): Promise<T> =>
  db.$transaction(async (tx) => {
    await setTenantContext(tx, { orgId });
    return fn(tx);
  });
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

const ownerA = (): ActingClient => h.api.as(h.fx.orgA.users.owner, h.fx.orgA.id);
const pmA = (): ActingClient => h.api.as(h.fx.orgA.users.project_manager, h.fx.orgA.id);
const employeeA = (): ActingClient => h.api.as(h.fx.orgA.users.employee, h.fx.orgA.id);
const ownerB = (): ActingClient => h.api.as(h.fx.orgB.users.owner, h.fx.orgB.id);

let seq = 0;
async function mkProject(over: Record<string, unknown> = {}): Promise<string> {
  const res = await ownerA().post<{ id: string }>('projects', {
    title: 'Files project',
    code: `F${String(++seq).padStart(2, '0')}${Math.floor(Math.random() * 90 + 10)}`,
    ownerMembershipId: h.fx.orgA.memberships.project_manager.id,
    startDate: '2026-12-14',
    targetDate: '2027-03-31',
    ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body.id;
}
async function mkDeliverable(projectId: string): Promise<string> {
  const res = await ownerA().post(`projects/${projectId}/deliverables`, { name: 'Brand guide' });
  expect(res.status, res.text).toBe(201);
  const { body } = await ownerA().get<{ deliverables: { id: string }[] }>(`projects/${projectId}`);
  return body.deliverables.at(-1)!.id;
}

interface Target {
  [key: string]: string;
  resourceType: string;
  resourceId: string;
}
const intent = (t: Target, bytes: Buffer, over: Record<string, unknown> = {}) => ({
  ...t,
  fileName: 'logo.png',
  mimeType: 'image/png',
  sizeBytes: bytes.length,
  sha256: sha(bytes),
  ...over,
});

const put = (t: Ticket, body: Buffer): Promise<Response> =>
  fetch(t.upload.url, { method: 'PUT', headers: t.upload.headers, body: new Uint8Array(body) });

/** The worker's database port: plan_worker inside the file's tenant, exactly like apps/worker. */
const repository: ScanRepository = {
  load: (organizationId, fileId) =>
    withTenant(
      organizationId,
      null,
      async (tx) => {
        const r = await tx.storedFile.findFirst({ where: { id: fileId, organizationId } });
        return r
          ? {
              id: r.id,
              status: r.status,
              fileName: r.fileName,
              declaredMime: r.declaredMime,
              sizeBytes: Number(r.sizeBytes),
              sha256: r.sha256,
            }
          : null;
      },
      { db: workerDb },
    ),
  recordVerdict: (organizationId, fileId, status, signature) =>
    withTenant(
      organizationId,
      null,
      async (tx) => {
        await tx.storedFile.updateMany({
          where: { id: fileId, organizationId, status: 'uploaded' },
          data: { status, scanSignature: signature, scannedAt: new Date() },
        });
      },
      { db: workerDb },
    ),
};
const policy = {
  maxBytes: MAX_BYTES,
  allowedMimeTypes: ['image/png', 'image/jpeg', 'application/pdf', 'text/plain'],
  maxPendingPerMember: MAX_PENDING,
};
const runScan = (fileId: string, orgId = h.fx.orgA.id) =>
  processScan({ repository, store, scanner, policy }, orgId, fileId);

/** intent -> PUT -> complete. */
async function upload(
  api: ActingClient,
  t: Target,
  bytes: Buffer,
  over: Record<string, unknown> = {},
  note?: string,
): Promise<FileDto> {
  const ticket = await api.post<Ticket>('files/uploads', intent(t, bytes, over));
  expect(ticket.status, ticket.text).toBe(201);
  expect((await put(ticket.body, bytes)).status).toBe(200);
  const done = await api.post<FileDto>(
    `files/${ticket.body.file.id}/complete`,
    note ? { note } : {},
  );
  expect(done.status, done.text).toBe(200);
  return done.body;
}
/** ... and the scan. */
async function uploadClean(
  api: ActingClient,
  t: Target,
  bytes = PNG(),
  over: Record<string, unknown> = {},
): Promise<FileDto> {
  const f = await upload(api, t, bytes, over);
  expect((await runScan(f.id)).result).toBe('clean');
  return f;
}

const inOrg = <T>(orgId: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  withTenant(orgId, null, fn, { db: h.systemDb });
const audit = (orgId: string, operation: string) =>
  inOrg(orgId, (tx) =>
    tx.auditLog.findMany({ where: { operation }, orderBy: { createdAt: 'asc' } }),
  );
const outboxScans = (orgId: string, fileId: string) =>
  inOrg(orgId, async (tx) =>
    (await tx.outboxEvent.findMany({ where: { eventType: 'file.scan_requested' } })).filter(
      (e) => (e.payload as { fileId: string }).fileId === fileId,
    ),
  );
/** Fixture access as the owner role: RLS still applies to it, so the tenant context is set like anywhere else. */
const asOwnerOf = <T>(fn: (tx: Tx) => Promise<T>, orgId = h.fx.orgA.id): Promise<T> =>
  withTenant(orgId, null, fn, { db: h.systemDb });
const dbFile = (id: string) =>
  asOwnerOf(
    (tx) =>
      tx.$queryRaw<
        { status: string; scan_signature: string | null; reject_reason: string | null }[]
      >`SELECT status, scan_signature, reject_reason FROM files WHERE id = ${id}::uuid`,
  ).then((r) => r[0]);

// ---- tests --------------------------------------------------------------------------------------

describe('authentication', () => {
  const uuid0 = '00000000-0000-4000-8000-000000000000';
  it.each([
    ['POST', 'files/uploads'],
    ['POST', `files/${uuid0}/complete`],
    ['GET', `files/${uuid0}/download`],
    ['GET', `files/${uuid0}`],
    ['DELETE', `files/${uuid0}`],
    ['GET', 'files'],
    ['GET', `files/deliverables/${uuid0}/versions`],
  ])('%s /%s without a token is 401', async (method, path) => {
    await expectUnauthorized(
      await h.api
        .anonymous(h.fx.orgA.id)
        .request(method, path, { body: method === 'GET' ? undefined : {} }),
    );
  });

  it('malformed ids are 400', async () => {
    expect((await pmA().get('files/nope/download')).status).toBe(400);
    expect((await pmA().post('files/nope/complete', {})).status).toBe(400);
  });
});

describe('upload -> complete -> scan -> download', () => {
  it('walks the full lifecycle and versions a deliverable', async () => {
    const projectId = await mkProject();
    const deliverableId = await mkDeliverable(projectId);
    const t: Target = { resourceType: 'deliverable', resourceId: deliverableId };
    const api = pmA();

    const bytes1 = PNG(40, 1);
    const ticket = await api.post<Ticket>('files/uploads', intent(t, bytes1));
    expect(ticket.status, ticket.text).toBe(201);
    expect(ticket.headers.get('cache-control')).toBe('no-store');
    expect(ticket.body.file).toMatchObject({ status: 'pending', usable: false, version: null });
    expect(ticket.body.upload.headers).toEqual({ 'content-type': 'image/png' });
    expect(ticket.body.upload.url).toContain('X-Amz-Signature=');

    // nothing uploaded yet
    const premature = await api.post(`files/${ticket.body.file.id}/complete`, {});
    expect([premature.status, errCode(premature)]).toEqual([409, 'UPLOAD_INCOMPLETE']);

    expect((await put(ticket.body, bytes1)).status).toBe(200);
    const done = await api.post<FileDto>(`files/${ticket.body.file.id}/complete`, {
      note: 'first cut',
    });
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({
      status: 'uploaded',
      usable: false,
      version: { versionNo: 1 },
    });

    // completing again is idempotent: no second version, no second scan request
    const again = await api.post<FileDto>(`files/${done.body.id}/complete`, {});
    expect(again.status).toBe(200);
    expect(again.body.version?.versionNo).toBe(1);
    expect(await outboxScans(h.fx.orgA.id, done.body.id)).toHaveLength(1);

    // NOT usable until clean
    const early = await api.get(`files/${done.body.id}/download`);
    expect([early.status, errCode(early)]).toEqual([409, 'FILE_NOT_AVAILABLE']);

    expect(await runScan(done.body.id)).toEqual({ result: 'clean' });
    expect(await runScan(done.body.id)).toEqual({ result: 'skipped' }); // idempotent

    const dl = await api.get<Download>(`files/${done.body.id}/download`);
    expect(dl.status, dl.text).toBe(200);
    expect(dl.headers.get('cache-control')).toBe('no-store');
    expect(dl.body).toMatchObject({
      fileName: 'logo.png',
      mimeType: 'image/png',
      sizeBytes: bytes1.length,
    });
    const served = await fetch(dl.body.url);
    expect(served.status).toBe(200);
    expect(served.headers.get('content-disposition')).toContain('attachment;');
    expect(Buffer.from(await served.arrayBuffer()).equals(bytes1)).toBe(true);
    // the URL names the FINAL key, never the incoming one
    expect(dl.body.url).toContain(`/files/${h.fx.orgA.id}/${done.body.id}?`);
    expect(await store.head(incomingKey(h.fx.orgA.id, done.body.id))).toBeNull();

    // a new upload creates the next immutable version; version 1 keeps working
    const second = await uploadClean(api, t, PNG(50, 2));
    const versions = await api.get<{ items: VersionDto[] }>(
      `files/deliverables/${deliverableId}/versions`,
    );
    expect(versions.status, versions.text).toBe(200);
    expect(versions.body.items.map((v) => v.versionNo)).toEqual([2, 1]);
    expect(versions.body.items[1]).toMatchObject({
      note: 'first cut',
      file: { id: done.body.id, status: 'clean', usable: true },
    });
    expect(versions.body.items[0]?.file.id).toBe(second.id);
    const v1 = await api.get<Download>(`files/${done.body.id}/download`);
    expect(Buffer.from(await (await fetch(v1.body.url)).arrayBuffer()).equals(bytes1)).toBe(true);

    const list = await api.get<{ items: FileDto[] }>('files', { query: t });
    expect(list.body.items).toHaveLength(2);

    // audited
    expect((await audit(h.fx.orgA.id, 'file.upload.start')).length).toBeGreaterThanOrEqual(2);
    expect((await audit(h.fx.orgA.id, 'file.download')).map((a) => a.resourceId)).toContain(
      done.body.id,
    );
  });

  it('numbers concurrent uploads of one deliverable uniquely', async () => {
    const deliverableId = await mkDeliverable(await mkProject());
    const t: Target = { resourceType: 'deliverable', resourceId: deliverableId };
    const files = await Promise.all([1, 2, 3, 4].map((i) => upload(pmA(), t, PNG(30 + i, i))));
    expect(files.map((f) => f.version?.versionNo).sort()).toEqual([1, 2, 3, 4]);
  });

  it('concurrent completes of the same file create one version and one scan request', async () => {
    const t: Target = {
      resourceType: 'deliverable',
      resourceId: await mkDeliverable(await mkProject()),
    };
    const bytes = PNG();
    const ticket = await pmA().post<Ticket>('files/uploads', intent(t, bytes));
    await put(ticket.body, bytes);
    const results = await Promise.all(
      [1, 2, 3].map(() => pmA().post<FileDto>(`files/${ticket.body.file.id}/complete`, {})),
    );
    // one of them does the work; whoever comes while it runs is asked to try again, and then sees the result
    for (const r of results) {
      if (r.status === 200) expect(r.body.version?.versionNo).toBe(1);
      else expect([r.status, errCode(r)]).toEqual([503, 'UPLOAD_BUSY']);
    }
    const again = await pmA().post<FileDto>(`files/${ticket.body.file.id}/complete`, {});
    expect(again.status, again.text).toBe(200);
    expect(again.body.version?.versionNo).toBe(1);
    expect(await outboxScans(h.fx.orgA.id, ticket.body.file.id)).toHaveLength(1);
  });

  it('parallel completes are bounded: 503 with Retry-After when saturated, and the upload is not lost', async () => {
    const t: Target = { resourceType: 'project', resourceId: await mkProject() };
    const bytes = PNG();
    const ticket = await pmA().post<Ticket>('files/uploads', intent(t, bytes));
    await put(ticket.body, bytes);
    const slots = h.app.get(CompletionSlots, { strict: false });
    const held = [1, 2, 3, 4].map((i) => slots.tryAcquire(`other-${i}`)!);
    const path = `files/${ticket.body.file.id}/complete`;
    const busy = await pmA().post(path, {});
    expect([busy.status, errCode(busy)]).toEqual([503, 'UPLOAD_BUSY']);
    expect(busy.headers.get('retry-after')).toBe('2');
    for (const free of held) free();
    expect((await pmA().post<FileDto>(path, {})).body.status).toBe('uploaded');
  });

  it('attaches to a project too (no version)', async () => {
    const t: Target = { resourceType: 'project', resourceId: await mkProject() };
    const f = await uploadClean(pmA(), t, Buffer.from('hello\n'), {
      fileName: 'notes.txt',
      mimeType: 'text/plain',
    });
    expect(f.version).toBeNull();
    expect((await pmA().get<Download>(`files/${f.id}/download`)).status).toBe(200);
  });
});

describe('delete', () => {
  const projectWithTeam = async () => {
    const projectId = await mkProject();
    const added = await ownerA().post(`projects/${projectId}/members`, {
      membershipId: h.fx.orgA.memberships.employee.id,
      role: 'contributor',
    });
    expect(added.status, added.text).toBeLessThan(300);
    return projectId;
  };

  it('the project owner deletes a file: gone from every read, kept and audited in the database', async () => {
    const t: Target = { resourceType: 'project', resourceId: await projectWithTeam() };
    const f = await uploadClean(employeeA(), t);
    // whoever only uploads cannot delete, not even their own file
    expect((await employeeA().request('DELETE', `files/${f.id}`)).status).toBe(403);
    // another organization never learns that it exists
    expect((await ownerB().request('DELETE', `files/${f.id}`)).status).toBe(404);

    const res = await pmA().request('DELETE', `files/${f.id}`);
    expect(res.status, res.text).toBe(204);
    for (const api of [pmA(), employeeA(), ownerA()]) {
      expect((await api.get(`files/${f.id}`)).status).toBe(404);
      expect((await api.get(`files/${f.id}/download`)).status).toBe(404);
      expect((await api.get<{ items: FileDto[] }>('files', { query: t })).body.items).toEqual([]);
    }
    expect((await pmA().request('DELETE', `files/${f.id}`)).status).toBe(404);
    expect((await dbFile(f.id))?.status).toBe('clean');
    const logs = (await audit(h.fx.orgA.id, 'file.delete')).filter((a) => a.resourceId === f.id);
    expect(logs).toHaveLength(1);
  });

  it('an organization owner deletes files of any project, the Studio included', async () => {
    const t: Target = { resourceType: 'project_studio', resourceId: await mkProject() };
    const f = await uploadClean(pmA(), t);
    expect((await ownerA().request('DELETE', `files/${f.id}`)).status).toBe(204);
  });

  it('a deleted deliverable version leaves the list and its number is not used again', async () => {
    const deliverableId = await mkDeliverable(await mkProject());
    const t: Target = { resourceType: 'deliverable', resourceId: deliverableId };
    await uploadClean(pmA(), t, PNG(40, 1));
    const v2 = await uploadClean(pmA(), t, PNG(41, 2));
    expect((await pmA().request('DELETE', `files/${v2.id}`)).status).toBe(204);
    const v3 = await uploadClean(pmA(), t, PNG(42, 3));
    expect(v3.version?.versionNo).toBe(3);
    const list = await pmA().get<{ items: VersionDto[] }>(
      `files/deliverables/${deliverableId}/versions`,
    );
    expect(list.body.items.map((v) => v.versionNo)).toEqual([3, 1]);
  });

  it('refuses a version that is shared with the client, until the share ends', async () => {
    const projectId = await mkProject();
    const deliverableId = await mkDeliverable(projectId);
    const f = await uploadClean(pmA(), { resourceType: 'deliverable', resourceId: deliverableId });
    const share = await asOwnerOf((tx) =>
      tx.clientShare.create({
        data: {
          organizationId: h.fx.orgA.id,
          projectId,
          resourceType: 'deliverable',
          resourceId: deliverableId,
          revision: 1,
          sharedByMembershipId: h.fx.orgA.memberships.project_manager.id,
        },
      }),
    );
    const refused = await pmA().request('DELETE', `files/${f.id}`);
    expect([refused.status, errCode(refused)]).toEqual([409, 'FILE_IN_USE']);
    expect((refused.body as ErrBody).error.details).toEqual({ usedBy: 'client_share' });
    await asOwnerOf((tx) =>
      tx.clientShare.updateMany({
        where: { id: share.id },
        data: {
          unsharedAt: new Date(),
          unsharedByMembershipId: h.fx.orgA.memberships.project_manager.id,
        },
      }),
    );
    expect((await pmA().request('DELETE', `files/${f.id}`)).status).toBe(204);
  });

  it('refuses files of an archived project', async () => {
    const projectId = await mkProject();
    const f = await uploadClean(pmA(), { resourceType: 'project', resourceId: projectId });
    const archived = await ownerA().post(`projects/${projectId}/transitions`, {
      to: 'archived',
      expectedVersion: (await ownerA().get<{ version: number }>(`projects/${projectId}`)).body
        .version,
    });
    expect(archived.status, archived.text).toBe(200);
    const res = await ownerA().request('DELETE', `files/${f.id}`);
    expect([res.status, errCode(res)]).toEqual([409, 'PROJECT_ARCHIVED']);
  });
});

describe('malware', () => {
  it('the EICAR test file is quarantined: unusable, deleted from storage, never downloadable', async () => {
    const t: Target = { resourceType: 'project', resourceId: await mkProject() };
    const f = await upload(pmA(), t, eicarTestFile(), {
      fileName: 'invoice.txt',
      mimeType: 'text/plain',
    });
    expect(f.status).toBe('uploaded');

    const out = await runScan(f.id);
    expect(out.result).toBe('quarantined');
    const row = await dbFile(f.id);
    expect(row?.status).toBe('quarantined');
    expect(row?.scan_signature).toMatch(/EICAR/i);

    const dl = await pmA().get(`files/${f.id}/download`);
    expect([dl.status, errCode(dl)]).toEqual([409, 'FILE_NOT_AVAILABLE']);
    expect((dl.body as ErrBody).error.details).toEqual({ status: 'quarantined' });
    expect(await store.head(incomingKey(h.fx.orgA.id, f.id))).toBeNull();
    expect(await store.head(finalKey(h.fx.orgA.id, f.id))).toBeNull();
    // a verdict is final: a re-run is a no-op
    expect(await runScan(f.id)).toEqual({ result: 'skipped' });
    // other members cannot even see it; the uploader sees its state
    expect((await ownerA().get(`files/${f.id}`)).status).toBe(404);
    expect((await pmA().get<FileDto>(`files/${f.id}`)).body.status).toBe('quarantined');
  });

  it('an object swapped after complete (URL still live) is quarantined, never served', async () => {
    const t: Target = { resourceType: 'project', resourceId: await mkProject() };
    const good = PNG(40, 7);
    const ticket = await pmA().post<Ticket>('files/uploads', intent(t, good));
    await put(ticket.body, good);
    expect((await pmA().post(`files/${ticket.body.file.id}/complete`, {})).status).toBe(200);
    // the same signed PUT still works for a few more seconds: overwrite with the same length, other bytes
    const swapped = PNG(40, 8);
    expect((await put(ticket.body, swapped)).status).toBe(200);
    const out = await runScan(ticket.body.file.id);
    expect(out).toEqual({
      result: 'quarantined',
      signature: 'PLAN.Verification.CHECKSUM_MISMATCH',
    });
    expect((await pmA().get(`files/${ticket.body.file.id}/download`)).status).toBe(409);
    expect(await store.head(finalKey(h.fx.orgA.id, ticket.body.file.id))).toBeNull();
  });

  it('a scanner outage fails closed: the file stays unusable, and recovers when the scanner is back', async () => {
    const t: Target = { resourceType: 'project', resourceId: await mkProject() };
    const f = await upload(pmA(), t, PNG(33, 4));
    const down = createClamavScanner({ host: '127.0.0.1', port: 1, timeoutMs: 500 });
    await expect(
      processScan({ repository, store, scanner: down, policy }, h.fx.orgA.id, f.id),
    ).rejects.toThrow();
    expect((await dbFile(f.id))?.status).toBe('uploaded');
    expect((await pmA().get(`files/${f.id}/download`)).status).toBe(409);
    expect(await store.head(finalKey(h.fx.orgA.id, f.id))).toBeNull();
    expect(await runScan(f.id)).toEqual({ result: 'clean' });
  });
});

describe('type, size and checksum validation', () => {
  it('refuses types that are not allowed and extensions that do not match', async () => {
    const t: Target = { resourceType: 'project', resourceId: await mkProject() };
    const b = PNG();
    const cases: [Record<string, unknown>, string][] = [
      [{ mimeType: 'text/html', fileName: 'x.html' }, 'FILE_TYPE_NOT_ALLOWED'],
      [{ mimeType: 'image/svg+xml', fileName: 'x.svg' }, 'FILE_TYPE_NOT_ALLOWED'],
      [{ mimeType: 'application/x-msdownload', fileName: 'x.exe' }, 'FILE_TYPE_NOT_ALLOWED'],
      [{ mimeType: 'image/webp', fileName: 'x.webp' }, 'FILE_TYPE_NOT_ALLOWED'], // verifiable, but not in this allowlist
      [{ fileName: 'malware.exe' }, 'FILE_EXTENSION_MISMATCH'],
      [{ fileName: 'logo' }, 'FILE_EXTENSION_MISMATCH'],
      [{ sizeBytes: MAX_BYTES + 1 }, 'FILE_SIZE_EXCEEDED'],
      [{ sizeBytes: 0 }, 'VALIDATION_FAILED'],
      [{ sha256: 'zz' }, 'VALIDATION_FAILED'],
    ];
    for (const [over, code] of cases) {
      const res = await pmA().post('files/uploads', intent(t, b, over));
      expect(res.status, JSON.stringify(over)).toBe(422);
      expect(errCode(res), JSON.stringify(over)).toBe(code);
    }
  });

  it('type spoofing: HTML declared as PNG is rejected at complete, deleted, and unusable', async () => {
    const t: Target = {
      resourceType: 'deliverable',
      resourceId: await mkDeliverable(await mkProject()),
    };
    const html = Buffer.from('<html><script>alert(document.cookie)</script></html>');
    const ticket = await pmA().post<Ticket>('files/uploads', intent(t, html));
    expect(ticket.status).toBe(201); // the declaration alone looks fine
    expect((await put(ticket.body, html)).status).toBe(200);
    const done = await pmA().post(`files/${ticket.body.file.id}/complete`, {});
    expect([done.status, errCode(done)]).toEqual([422, 'FILE_CONTENT_TYPE_MISMATCH']);
    expect(await dbFile(ticket.body.file.id)).toMatchObject({
      status: 'rejected',
      reject_reason: 'CONTENT_TYPE_MISMATCH',
    });
    expect(await store.head(incomingKey(h.fx.orgA.id, ticket.body.file.id))).toBeNull();
    // no deliverable version was created and the file cannot be downloaded
    const versions = await pmA().get<{ items: VersionDto[] }>(
      `files/deliverables/${t.resourceId}/versions`,
    );
    expect(versions.body.items).toEqual([]);
    expect((await pmA().get(`files/${ticket.body.file.id}/download`)).status).toBe(409);
  });

  it('a wrong size or checksum at complete is rejected', async () => {
    const t: Target = { resourceType: 'project', resourceId: await mkProject() };
    const declared = PNG(40, 1);
    // stored through the server's own credentials: a client holding only the presigned URL cannot do this
    const a = await pmA().post<Ticket>('files/uploads', intent(t, declared));
    await store.put(incomingKey(h.fx.orgA.id, a.body.file.id), PNG(80, 1), 'image/png');
    const r1 = await pmA().post(`files/${a.body.file.id}/complete`, {});
    expect([r1.status, errCode(r1)]).toEqual([422, 'FILE_SIZE_MISMATCH']);
    // same length, different bytes
    const b = await pmA().post<Ticket>('files/uploads', intent(t, declared));
    await store.put(incomingKey(h.fx.orgA.id, b.body.file.id), PNG(40, 9), 'image/png');
    const r2 = await pmA().post(`files/${b.body.file.id}/complete`, {});
    expect([r2.status, errCode(r2)]).toEqual([422, 'FILE_CHECKSUM_MISMATCH']);
    // larger than the policy allows
    const c = await pmA().post<Ticket>('files/uploads', intent(t, declared));
    await store.put(
      incomingKey(h.fx.orgA.id, c.body.file.id),
      Buffer.concat([PNG(), Buffer.alloc(MAX_BYTES)]),
      'image/png',
    );
    const r3 = await pmA().post(`files/${c.body.file.id}/complete`, {});
    expect([r3.status, errCode(r3)]).toEqual([422, 'FILE_SIZE_EXCEEDED']);
    for (const id of [a.body.file.id, b.body.file.id, c.body.file.id]) {
      expect((await dbFile(id))?.status).toBe('rejected');
      expect(await store.head(incomingKey(h.fx.orgA.id, id))).toBeNull();
    }
  });

  it('the upload URL itself enforces the declared length and type', async () => {
    const t: Target = { resourceType: 'project', resourceId: await mkProject() };
    const declared = PNG(40);
    const ticket = await pmA().post<Ticket>('files/uploads', intent(t, declared));
    const tooBig = await fetch(ticket.body.upload.url, {
      method: 'PUT',
      headers: ticket.body.upload.headers,
      body: new Uint8Array(PNG(4000)),
    });
    expect(tooBig.ok).toBe(false);
    const wrongType = await fetch(ticket.body.upload.url, {
      method: 'PUT',
      headers: { 'content-type': 'text/html' },
      body: new Uint8Array(declared),
    });
    expect(wrongType.ok).toBe(false);
    expect(await store.head(incomingKey(h.fx.orgA.id, ticket.body.file.id))).toBeNull();
  });

  it('limits unfinished uploads per member', async () => {
    const fresh = await h.freshOrg('Pending');
    const member = await fresh.addMember('project_manager');
    const api = h.api.as(member.user, fresh.org.id);
    const proj = await h.api.as(fresh.owner.user, fresh.org.id).post<{ id: string }>('projects', {
      title: 'P',
      code: 'PN01',
      ownerMembershipId: member.membership.id,
      startDate: '2026-12-14',
      targetDate: '2027-03-31',
    });
    expect(proj.status, proj.text).toBe(201);
    const t: Target = { resourceType: 'project', resourceId: proj.body.id };
    for (let i = 0; i < MAX_PENDING; i++) {
      expect((await api.post('files/uploads', intent(t, PNG(20 + i)))).status).toBe(201);
    }
    const over = await api.post('files/uploads', intent(t, PNG(99)));
    expect([over.status, errCode(over)]).toEqual([429, 'TOO_MANY_PENDING_UPLOADS']);
  });
});

describe('expiry', () => {
  it('an expired upload URL fails and an expired download URL fails', async () => {
    const t: Target = { resourceType: 'project', resourceId: await mkProject() };
    const f = await uploadClean(pmA(), t, PNG(45, 3));
    const dl = await pmA().get<Download>(`files/${f.id}/download`);
    expect((await fetch(dl.body.url)).status).toBe(200);
    const bytes = PNG(46, 3);
    const ticket = await pmA().post<Ticket>('files/uploads', intent(t, bytes));
    await new Promise((r) => setTimeout(r, (SIGNED_URL_TTL + 1.5) * 1000));
    expect((await fetch(dl.body.url)).status).toBe(403);
    expect((await put(ticket.body, bytes)).status).toBe(403);
    // nothing arrived, so it cannot be completed
    const done = await pmA().post(`files/${ticket.body.file.id}/complete`, {});
    expect([done.status, errCode(done)]).toEqual([409, 'UPLOAD_INCOMPLETE']);
    // a fresh URL for the same file works again (authorization is re-evaluated on every call)
    const fresh = await pmA().get<Download>(`files/${f.id}/download`);
    expect((await fetch(fresh.body.url)).status).toBe(200);
  });

  it('an upload intent that is long expired cannot be completed (410)', async () => {
    const t: Target = { resourceType: 'project', resourceId: await mkProject() };
    const bytes = PNG(44);
    const ticket = await pmA().post<Ticket>('files/uploads', intent(t, bytes));
    await put(ticket.body, bytes);
    await asOwnerOf(
      (tx) =>
        tx.$executeRaw`UPDATE files SET expires_at = now() - interval '1 hour' WHERE id = ${ticket.body.file.id}::uuid`,
    );
    const done = await pmA().post(`files/${ticket.body.file.id}/complete`, {});
    expect([done.status, errCode(done)]).toEqual([410, 'UPLOAD_EXPIRED']);
  });
});

describe('access control', () => {
  it('cross-tenant: another organization can neither see, complete, list, download nor upload', async () => {
    const projectId = await mkProject();
    const t: Target = { resourceType: 'project', resourceId: projectId };
    const clean = await uploadClean(pmA(), t);
    const pending = await pmA().post<Ticket>('files/uploads', intent(t, PNG(77)));

    const b = ownerB();
    for (const res of [
      await b.get(`files/${clean.id}`),
      await b.get(`files/${clean.id}/download`),
      await b.post(`files/${pending.body.file.id}/complete`, {}),
      await b.get('files', { query: t }),
      await b.post('files/uploads', intent(t, PNG())),
    ]) {
      expect(res.status, res.text).toBe(404);
      expect(errCode(res)).toBe('NOT_FOUND');
    }
    // the same user with a forged org header is refused outright
    const forged = await h.api
      .as(h.fx.orgB.users.owner, h.fx.orgA.id)
      .get(`files/${clean.id}/download`);
    expect(forged.status).toBe(403);
    // at the database level too: org B's tenant context cannot read org A's rows
    const seen = await withTenant(
      h.fx.orgB.id,
      null,
      (tx) => tx.storedFile.count({ where: { id: clean.id } }),
      { db: h.db },
    );
    expect(seen).toBe(0);
  });

  it('a member who cannot see the project cannot see its files; one who can, can download', async () => {
    const projectId = await mkProject(); // visibility "members": the employee is not a member
    const t: Target = { resourceType: 'project', resourceId: projectId };
    const f = await uploadClean(pmA(), t);
    expect((await employeeA().get(`files/${f.id}/download`)).status).toBe(404);
    expect((await employeeA().get(`files/${f.id}`)).status).toBe(404);
    expect((await employeeA().get('files', { query: t })).status).toBe(404);

    const added = await pmA().post(`projects/${projectId}/members`, {
      membershipId: h.fx.orgA.memberships.employee.id,
      role: 'contributor',
    });
    expect(added.status, added.text).toBeLessThan(300);
    const dl = await employeeA().get<Download>(`files/${f.id}/download`);
    expect(dl.status, dl.text).toBe(200);
    // access is evaluated at download time: remove the member and the same file is 404 again
    const detail = await pmA().get<{ members: { membershipId: string }[] }>(
      `projects/${projectId}`,
    );
    expect(
      detail.body.members.some((m) => m.membershipId === h.fx.orgA.memberships.employee.id),
    ).toBe(true);
    const removed = await pmA().delete(
      `projects/${projectId}/members/${h.fx.orgA.memberships.employee.id}`,
    );
    expect(removed.status, removed.text).toBeLessThan(300);
    expect((await employeeA().get(`files/${f.id}/download`)).status).toBe(404);
  });

  it('a role without file.upload cannot start an upload (403), but may download what it can see', async () => {
    const projectId = await mkProject({
      members: [{ membershipId: h.fx.orgA.memberships.publisher.id, role: 'viewer' }],
    });
    const t: Target = { resourceType: 'project', resourceId: projectId };
    const f = await uploadClean(pmA(), t);
    const publisher = h.api.as(h.fx.orgA.users.publisher, h.fx.orgA.id);
    expect((await publisher.post('files/uploads', intent(t, PNG()))).status).toBe(403);
    expect((await publisher.get(`files/${f.id}/download`)).status).toBe(200);
  });

  it('people outside the project cannot upload to it or see its files, whatever their role is', async () => {
    const t: Target = {
      resourceType: 'project',
      resourceId: await mkProject({ visibility: 'org' }),
    };
    const f = await uploadClean(pmA(), t);
    const outsider = h.api.as(h.fx.orgA.users.department_manager, h.fx.orgA.id);
    expect((await outsider.post('files/uploads', intent(t, PNG()))).status).toBe(404);
    expect((await outsider.get('files', { query: t })).status).toBe(404);
    expect((await outsider.get(`files/${f.id}/download`)).status).toBe(404);
  });

  it("another member's unfinished upload is invisible and cannot be completed", async () => {
    const t: Target = {
      resourceType: 'project',
      resourceId: await mkProject({ visibility: 'org' }),
    };
    const bytes = PNG(36);
    const ticket = await pmA().post<Ticket>('files/uploads', intent(t, bytes));
    await put(ticket.body, bytes);
    expect((await ownerA().post(`files/${ticket.body.file.id}/complete`, {})).status).toBe(404);
    expect((await ownerA().get(`files/${ticket.body.file.id}`)).status).toBe(404);
    expect((await ownerA().get<{ items: FileDto[] }>('files', { query: t })).body.items).toEqual(
      [],
    );
    expect((await pmA().get<{ items: FileDto[] }>('files', { query: t })).body.items).toHaveLength(
      1,
    );
  });

  it('an archived project is read-only for uploads, but files stay downloadable', async () => {
    const projectId = await mkProject();
    const t: Target = { resourceType: 'project', resourceId: projectId };
    const f = await uploadClean(pmA(), t);
    expect((await moveProject(ownerA(), projectId, 'archived')).status).toBe(200);
    const res = await pmA().post('files/uploads', intent(t, PNG()));
    expect([res.status, errCode(res)]).toEqual([409, 'PROJECT_ARCHIVED']);
    expect((await pmA().get(`files/${f.id}/download`)).status).toBe(200);
  });

  it('unknown targets, unregistered resource types and unknown ids', async () => {
    const uuid0 = '00000000-0000-4000-8000-000000000000';
    const bytes = PNG();
    const noType = await pmA().post(
      'files/uploads',
      intent({ resourceType: 'unregistered', resourceId: uuid0 }, bytes),
    );
    expect([noType.status, errCode(noType)]).toEqual([422, 'FILE_TARGET_UNSUPPORTED']);
    expect(
      (
        await pmA().post(
          'files/uploads',
          intent({ resourceType: 'project', resourceId: uuid0 }, bytes),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await pmA().post(
          'files/uploads',
          intent({ resourceType: 'deliverable', resourceId: uuid0 }, bytes),
        )
      ).status,
    ).toBe(404);
    expect((await pmA().get(`files/${uuid0}/download`)).status).toBe(404);
    expect(
      (await pmA().get('files', { query: { resourceType: 'unregistered', resourceId: uuid0 } }))
        .status,
    ).toBe(422);
  });

  it('other modules attach files by registering an authorizer (fail closed until they do)', async () => {
    const registry = h.app.get(FileAuthorizerRegistry);
    expect(registry.types()).toEqual(expect.arrayContaining(['deliverable', 'project']));
    const seen: string[] = [];
    registry.register({
      resourceType: 'probe_item',
      async authorizeRead(_tx, actor, id) {
        seen.push(`read:${id}`);
        if (actor.userId !== h.fx.orgA.users.project_manager.id)
          throw Object.assign(new Error('no'), { getStatus: () => 403 });
      },
      async authorizeUpload(_tx, _actor, id) {
        seen.push(`upload:${id}`);
      },
    });
    const noop = async (): Promise<void> => undefined;
    expect(() =>
      registry.register({ resourceType: 'probe_item', authorizeRead: noop, authorizeUpload: noop }),
    ).toThrow(/already registered/);
    expect(() =>
      registry.register({ resourceType: 'Bad-Type', authorizeRead: noop, authorizeUpload: noop }),
    ).toThrow(/Invalid/);
    const target: Target = {
      resourceType: 'probe_item',
      resourceId: '33333333-3333-4333-8333-333333333333',
    };
    const f = await uploadClean(pmA(), target);
    expect(f.version).toBeNull();
    expect((await pmA().get(`files/${f.id}/download`)).status).toBe(200);
    expect(seen).toEqual(
      expect.arrayContaining([`upload:${target.resourceId}`, `read:${target.resourceId}`]),
    );
    // the authorizer's denial surfaces as 404 (no existence oracle)
    expect((await ownerA().get(`files/${f.id}/download`)).status).toBe(404);
  });
});

describe('database guards', () => {
  it('plan_app cannot declare a file clean, rewrite its identity, or touch versions; plan_worker only writes the verdict, once', async () => {
    const t: Target = {
      resourceType: 'deliverable',
      resourceId: await mkDeliverable(await mkProject()),
    };
    const f = await upload(pmA(), t, PNG(), {});
    const orgId = h.fx.orgA.id;
    const asApp = <T>(fn: (tx: Tx) => Promise<T>) => withTenant(orgId, null, fn, { db: h.db });
    const asWorker = <T>(fn: (tx: Tx) => Promise<T>) =>
      withTenant(orgId, null, fn, { db: workerDb });

    await expect(
      asApp((tx) => tx.$executeRaw`UPDATE files SET status = 'clean' WHERE id = ${f.id}::uuid`),
    ).rejects.toThrow(/scan worker/);
    await expect(
      asApp(
        (tx) => tx.$executeRaw`UPDATE files SET sha256 = repeat('a', 64) WHERE id = ${f.id}::uuid`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asApp((tx) => tx.$executeRaw`UPDATE files SET scan_signature = 'x' WHERE id = ${f.id}::uuid`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asApp((tx) => tx.$executeRaw`DELETE FROM files WHERE id = ${f.id}::uuid`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asApp((tx) => tx.$executeRaw`UPDATE deliverable_versions SET note = 'x'`),
    ).rejects.toThrow(/permission denied/);
    await expect(asApp((tx) => tx.$executeRaw`DELETE FROM deliverable_versions`)).rejects.toThrow(
      /permission denied/,
    );

    await expect(
      asWorker(
        (tx) => tx.$executeRaw`UPDATE files SET sha256 = repeat('b', 64) WHERE id = ${f.id}::uuid`,
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asWorker(
        (tx) => tx.$executeRaw`UPDATE files SET status = 'pending' WHERE id = ${f.id}::uuid`,
      ),
    ).rejects.toThrow(/illegal file status change/);
    await asWorker(
      (tx) =>
        tx.$executeRaw`UPDATE files SET status = 'clean', scanned_at = now() WHERE id = ${f.id}::uuid`,
    );
    await expect(
      asWorker(
        (tx) =>
          tx.$executeRaw`UPDATE files SET status = 'quarantined', scan_signature = 'x', scanned_at = now() WHERE id = ${f.id}::uuid`,
      ),
    ).rejects.toThrow(/illegal file status change/);
    await expect(
      asWorker((tx) => tx.$executeRaw`INSERT INTO files (organization_id) VALUES (${orgId}::uuid)`),
    ).rejects.toThrow(/permission denied/);
  });

  it('a version can only point at a file uploaded for that deliverable and is immutable', async () => {
    const d1 = await mkDeliverable(await mkProject());
    const d2 = await mkDeliverable(await mkProject());
    const f = await upload(pmA(), { resourceType: 'deliverable', resourceId: d1 }, PNG(), {});
    await expect(
      asOwnerOf(
        (tx) =>
          tx.$executeRaw`INSERT INTO deliverable_versions (organization_id, deliverable_id, version_no, file_id, created_by_membership_id)
        VALUES (${h.fx.orgA.id}::uuid, ${d2}::uuid, 1, ${f.id}::uuid, ${h.fx.orgA.memberships.project_manager.id}::uuid)`,
      ),
    ).rejects.toThrow(/not uploaded for this deliverable/);
    await expect(
      asOwnerOf(
        (tx) =>
          tx.$executeRaw`UPDATE deliverable_versions SET note = 'tamper' WHERE file_id = ${f.id}::uuid`,
      ),
    ).rejects.toThrow(/immutable/);
    await expect(
      asOwnerOf(
        (tx) => tx.$executeRaw`DELETE FROM deliverable_versions WHERE file_id = ${f.id}::uuid`,
      ),
    ).rejects.toThrow(/immutable/);
  });
});
