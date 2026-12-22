import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from 'vitest';
import { createHarness, type Harness } from './testing/harness.js';
import './testing/provided.js';

let h: Harness;
let child: ChildProcess | undefined;
beforeAll(async () => {
  h = await createHarness(inject('infra'));
});
afterEach(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await once(child, 'exit');
  }
  child = undefined;
});
afterAll(async () => {
  await h?.close();
});

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Windows needs SystemRoot / TEMP / TMP in a child's environment: without them `os.tmpdir()` in the child resolves to
 * the relative path `undefined\temp`, and tsx writes its compile cache under the cwd (`apps/worker/undefined/...`).
 * The keys are looked up case-insensitively: under Git Bash they arrive as SYSTEMROOT / TEMP, and the test runner's
 * copy of process.env is a plain (case-sensitive) object.
 */
function platformEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of ['PATH', 'SystemRoot', 'TEMP', 'TMP']) {
    const key = Object.keys(process.env).find((k) => k.toUpperCase() === name.toUpperCase());
    const value = key ? process.env[key] : undefined;
    if (value) out[name] = value;
  }
  return out;
}

let dbg = (): string => '';
function launch(env: Record<string, string>): { proc: ChildProcess; output: () => string } {
  let out = '';
  const proc = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: new URL('..', import.meta.url),
    env: { ...platformEnv(), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  proc.stdout?.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr?.on('data', (d: Buffer) => (out += d.toString()));
  child = proc;
  dbg = () => out;
  return { proc, output: () => out };
}

const baseEnv = (healthPort: number): Record<string, string> => ({
  NODE_ENV: 'development',
  // Hermetic: never pick up a developer's repository .env (it may point at services these tests do not start).
  PLAN_SKIP_DOTENV: '1',
  WORKER_DATABASE_URL: h.infra.workerUrl,
  VALKEY_URL: h.infra.valkeyUrl,
  QUEUE_PREFIX: `m${Date.now().toString(36)}`,
  OUTBOX_POLL_INTERVAL_MS: '100',
  WORKER_HEALTH_PORT: String(healthPort),
  SMTP_HOST: h.infra.smtpHost,
  SMTP_PORT: String(h.infra.smtpPort),
  EMAIL_FROM: 'Plane <no-reply@plan.test>',
  APP_URL: 'http://localhost:3000',
  SESSION_SECRET: 'worker-integration-test-secret-0123456789',
});

async function waitReady(port: number, timeoutMs = 60_000): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/ready`);
      if (res.status === 200) return res;
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) throw new Error('worker did not become ready: ' + dbg());
    await sleep(200);
  }
}

describe('the worker process (src/main.ts)', () => {
  it('boots from environment variables, reports ready (database + valkey) and delivers an invitation', async () => {
    const port = await freePort();
    const org = await h.newOrg();
    const ev = await h.invitationEvent(org);
    // Same sealing key as the process derives from SESSION_SECRET (see harness).
    launch(baseEnv(port));
    const res = await waitReady(port);
    expect(await res.json()).toEqual({
      status: 'ready',
      checks: [
        { name: 'database', status: 'ok' },
        { name: 'valkey', status: 'ok' },
      ],
    });
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
    await h.waitForMail(ev.email);
    await h.waitForEvent(org, ev.id, (r) => r.dispatchedAt !== null);
  });

  it('refuses to start in production with an unauthenticated plain-text relay (no dev defaults in prod)', async () => {
    const port = await freePort();
    const { proc, output } = launch({
      ...baseEnv(port),
      NODE_ENV: 'production',
      APP_URL: 'https://plan.example.com',
    });
    const [code] = (await once(proc, 'exit')) as [number | null];
    expect(code).toBe(1);
    expect(output()).toMatch(/SMTP needs TLS/);
  });

  it('refuses to start without its configuration', async () => {
    const { proc, output } = launch({ NODE_ENV: 'production' }); // production never reads a .env file;
    const [code] = (await once(proc, 'exit')) as [number | null];
    expect(code).toBe(1);
    expect(output()).toMatch(/WORKER_DATABASE_URL is required/);
  });
});
