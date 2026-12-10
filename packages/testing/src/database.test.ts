import { afterEach, describe, expect, it, vi } from 'vitest';
import { startTestDatabase } from './database.js';

describe('startTestDatabase reuse mode', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('requires the migrator url alongside TEST_DATABASE_URL', async () => {
    vi.stubEnv('TEST_DATABASE_URL', 'postgresql://plan_app:x@127.0.0.1:1/db');
    vi.stubEnv('TEST_DATABASE_MIGRATION_URL', '');
    await expect(startTestDatabase()).rejects.toThrow(/TEST_DATABASE_MIGRATION_URL/);
  });

  it('skips the container when both urls are set', async () => {
    vi.stubEnv('TEST_DATABASE_URL', 'postgresql://plan_app:x@127.0.0.1:1/db');
    vi.stubEnv('TEST_DATABASE_MIGRATION_URL', 'postgresql://plan_migrator:x@127.0.0.1:1/db');
    const db = await startTestDatabase();
    expect(db.reused).toBe(true);
    expect(db.appUrl).toContain('plan_app');
    await db.stop();
  });
});
