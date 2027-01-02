import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ByteBudget } from './byte-budget.js';
import type { Scanner } from './clamav.js';
import { ObjectTooLargeError, ScannerUnavailableError, StorageError } from './errors.js';
import { finalKey, incomingKey } from './keys.js';
import type { ObjectStore } from './s3.js';
import {
  ScanFatalError,
  ScanRetryError,
  processScan,
  type ScanFileRecord,
  type ScanRepository,
} from './scan.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const FILE = '22222222-2222-4222-8222-222222222222';
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32, 5),
]);
const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const policy = { maxBytes: 1000, allowedMimeTypes: ['image/png'], maxPendingPerMember: 5 };

function setup(
  over: {
    objects?: Record<string, Buffer>;
    status?: string;
    scan?: Scanner['scan'];
    failPut?: boolean;
  } = {},
) {
  const objects = new Map<string, Buffer>(
    Object.entries(over.objects ?? { [incomingKey(ORG, FILE)]: PNG }),
  );
  const record: ScanFileRecord = {
    id: FILE,
    status: over.status ?? 'uploaded',
    fileName: 'a.png',
    declaredMime: 'image/png',
    sizeBytes: PNG.length,
    sha256: sha(PNG),
  };
  const verdicts: { status: string; signature: string | null }[] = [];
  const repository: ScanRepository = {
    load: async () => record,
    recordVerdict: async (_o, _f, status, signature) => void verdicts.push({ status, signature }),
  };
  const store = {
    async get(key: string, max: number) {
      const b = objects.get(key);
      if (b && b.length > max) throw new ObjectTooLargeError('too big');
      return b ?? null;
    },
    async put(key: string, body: Buffer) {
      if (over.failPut) throw new StorageError('down');
      objects.set(key, body);
    },
    async delete(key: string) {
      objects.delete(key);
    },
  } as unknown as ObjectStore;
  const scanner: Scanner = {
    scan: over.scan ?? (async () => ({ status: 'clean' })),
    ping: async () => undefined,
  };
  return { objects, verdicts, deps: { repository, store, scanner, policy } };
}

describe('processScan', () => {
  it('reads a file only when it fits the memory budget, and gives the bytes back in every case', async () => {
    const budget = new ByteBudget(PNG.length * 2);
    let inFlight = 0;
    let most = 0;
    const run = async (fail: boolean) => {
      const t = setup({
        scan: async () => {
          most = Math.max(most, ++inFlight);
          await new Promise((r) => setTimeout(r, 5));
          inFlight--;
          if (fail) throw new ScannerUnavailableError('down');
          return { status: 'clean' };
        },
      });
      await processScan({ ...t.deps, budget }, ORG, FILE).catch(() => undefined);
    };
    await Promise.all([false, true, false, true, false].map(run));
    expect(most).toBe(2);
    expect(budget.inUse).toBe(0);
  });

  it('a clean file is copied to the final key and then marked clean; the incoming object is removed', async () => {
    const t = setup();
    expect(await processScan(t.deps, ORG, FILE)).toEqual({ result: 'clean' });
    expect(t.objects.has(incomingKey(ORG, FILE))).toBe(false);
    expect(t.objects.get(finalKey(ORG, FILE))?.equals(PNG)).toBe(true);
    expect(t.verdicts).toEqual([{ status: 'clean', signature: null }]);
  });

  it('an infected file is quarantined and no object remains', async () => {
    const t = setup({
      scan: async () => ({ status: 'infected', signature: 'Win.Test.EICAR_HDB-1' }),
    });
    expect(await processScan(t.deps, ORG, FILE)).toEqual({
      result: 'quarantined',
      signature: 'Win.Test.EICAR_HDB-1',
    });
    expect(t.objects.size).toBe(0);
    expect(t.verdicts).toEqual([{ status: 'quarantined', signature: 'Win.Test.EICAR_HDB-1' }]);
  });

  it('an object overwritten after complete is quarantined and never scanned as the declared file', async () => {
    let scanned = false;
    const t = setup({
      objects: { [incomingKey(ORG, FILE)]: Buffer.from('<html>evil</html>') },
      scan: async () => ((scanned = true), { status: 'clean' as const }),
    });
    const out = await processScan(t.deps, ORG, FILE);
    expect(out).toEqual({ result: 'quarantined', signature: 'PLAN.Verification.SIZE_MISMATCH' });
    expect(scanned).toBe(false);
    expect(t.objects.size).toBe(0);
  });

  it('same length but different bytes is a checksum mismatch', async () => {
    const other = Buffer.from(PNG);
    other[other.length - 1] = 9;
    const t = setup({ objects: { [incomingKey(ORG, FILE)]: other } });
    expect(await processScan(t.deps, ORG, FILE)).toEqual({
      result: 'quarantined',
      signature: 'PLAN.Verification.CHECKSUM_MISMATCH',
    });
  });

  it('an object over the size limit is quarantined', async () => {
    const t = setup({ objects: { [incomingKey(ORG, FILE)]: Buffer.alloc(5000) } });
    expect(await processScan(t.deps, ORG, FILE)).toEqual({
      result: 'quarantined',
      signature: 'PLAN.Verification.SIZE_EXCEEDED',
    });
  });

  it('FAIL CLOSED: a scanner outage retries and records no verdict', async () => {
    const t = setup({
      scan: async () => {
        throw new ScannerUnavailableError('down');
      },
    });
    await expect(processScan(t.deps, ORG, FILE)).rejects.toBeInstanceOf(ScanRetryError);
    expect(t.verdicts).toEqual([]);
    expect(t.objects.has(finalKey(ORG, FILE))).toBe(false); // nothing servable was created
  });

  it('a storage failure while publishing retries and records no verdict', async () => {
    const t = setup({ failPut: true });
    await expect(processScan(t.deps, ORG, FILE)).rejects.toBeInstanceOf(ScanRetryError);
    expect(t.verdicts).toEqual([]);
  });

  it('a missing object is fatal, a file with a verdict is skipped, an unknown file is fatal', async () => {
    await expect(processScan(setup({ objects: {} }).deps, ORG, FILE)).rejects.toBeInstanceOf(
      ScanFatalError,
    );
    const done = setup({ status: 'clean' });
    expect(await processScan(done.deps, ORG, FILE)).toEqual({ result: 'skipped' });
    expect(done.verdicts).toEqual([]);
    const missing = setup();
    missing.deps.repository.load = async () => null;
    await expect(processScan(missing.deps, ORG, FILE)).rejects.toBeInstanceOf(ScanFatalError);
  });

  it('recovers when the crash happened after the final copy and before the verdict', async () => {
    const t = setup({ objects: { [finalKey(ORG, FILE)]: PNG } });
    expect(await processScan(t.deps, ORG, FILE)).toEqual({ result: 'clean' });
  });
});
