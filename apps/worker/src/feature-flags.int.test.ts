import { randomUUID } from 'node:crypto';
import { withTenant } from '@plan/database';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createWorkerFeatureFlags } from './feature-flags.js';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

// Task 4.6a: the worker reads the same flags as the API, per tenant, under RLS, and cannot write them.

let h: Harness;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterAll(async () => {
  await h?.close();
});

describe('worker feature flag accessor', () => {
  it('applies platform defaults, then the tenant override, and never another tenant override', async () => {
    const a = await h.newOrg();
    const b = await h.newOrg();
    const flags = createWorkerFeatureFlags(h.workerDb, {});
    expect(await flags.isEnabled(a, 'ai')).toBe(true);
    expect(await flags.isEnabled(a, 'search.meilisearch')).toBe(false);

    await withTenant(
      a,
      randomUUID(),
      (tx) =>
        tx.tenantFeatureFlag.createMany({
          data: [
            { organizationId: a, key: 'ai', enabled: false },
            { organizationId: a, key: 'search.meilisearch', enabled: true },
          ],
        }),
      { db: h.appDb },
    );

    expect(await flags.isEnabled(a, 'ai')).toBe(false);
    expect(await flags.isEnabled(a, 'search.meilisearch')).toBe(true);
    expect(await flags.isEnabled(b, 'ai')).toBe(true);
    expect(await flags.isEnabled(b, 'search.meilisearch')).toBe(false);
  });

  it('honours FEATURE_FLAG_DEFAULTS and the worker role cannot write flags', async () => {
    const a = await h.newOrg();
    const flags = createWorkerFeatureFlags(h.workerDb, { FEATURE_FLAG_DEFAULTS: 'ai=false' });
    expect(await flags.isEnabled(a, 'ai')).toBe(false);
    await expect(
      h.workerDb.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.org_id', ${a}, true)`;
        await tx.tenantFeatureFlag.create({
          data: { organizationId: a, key: 'ai', enabled: true },
        });
      }),
    ).rejects.toThrow();
  });
});
