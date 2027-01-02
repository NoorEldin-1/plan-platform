// Helpers shared by the recovery drills (tests/recovery/drill.mjs, tests/recovery/upgrade-drill.mjs).
// They run in CI only (job `recovery`, GitHub-hosted runner): Docker, the dev compose stack, the backup image.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const logDir = join(root, 'test-results', 'recovery');
export const BACKUP_IMAGE = process.env.RECOVERY_BACKUP_IMAGE ?? 'plan-backup:ci';

// The backup container runs as the runner's user, so the sets and keys it writes stay readable by the drill.
export const asRunner = process.getuid
  ? ['--user', `${process.getuid()}:${process.getgid()}`, '-e', 'HOME=/tmp']
  : [];

export const log = (msg) => console.log(`\n[recovery] ${msg}`);

/** Throws with a readable message when a condition does not hold. */
export function check(cond, msg) {
  if (!cond) throw new Error(`assertion failed: ${msg}`);
  console.log(`[recovery]   ok: ${msg}`);
}

export function run(
  cmd,
  args,
  { env = process.env, cwd = root, input, quiet = false, capture = false } = {},
) {
  if (!quiet) log(`$ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, {
    cwd,
    env,
    input,
    // capture: stdout is returned (the scripts print the set name there), stderr (their log) streams to the job.
    stdio:
      quiet || input !== undefined
        ? ['pipe', 'pipe', 'pipe']
        : capture
          ? ['inherit', 'pipe', 'inherit']
          : 'inherit',
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) {
    const detail = quiet || input !== undefined ? `\n${r.stdout ?? ''}${r.stderr ?? ''}` : '';
    throw new Error(`${cmd} ${args.join(' ')} exited with ${r.status ?? r.signal}${detail}`);
  }
  return (r.stdout ?? '').trim();
}

/** Like run() but returns { status, out } instead of throwing (for the commands that must fail). */
export function tryRun(cmd, args, { env = process.env, cwd = root } = {}) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

export function composeOf(project, files) {
  const base = ['compose', '-p', project, ...files.flatMap((f) => ['-f', f])];
  /** Containers that really failed: a non-zero exit or an unhealthy health check. */
  const broken = () => {
    const r = tryRun('docker', [
      ...base,
      'ps',
      '-a',
      '--format',
      '{{.Name}} {{.State}} {{.Status}}',
    ]);
    return r.out
      .split('\n')
      .filter(Boolean)
      .filter((l) => /unhealthy/.test(l) || (/exited/.test(l) && !/Exited \(0\)/.test(l)));
  };
  return {
    project,
    run: (args) => run('docker', [...base, ...args]),
    /**
     * `up -d --wait`. Compose sometimes reports a one-shot init container that finished with 0 as a failure while
     * it is still waiting for the others (seen with seaweedfs-init): then wait again. Anything that really failed
     * (non-zero exit, unhealthy) fails at once.
     */
    up: (services = []) => {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return run('docker', [...base, 'up', '-d', '--wait', ...services]);
        } catch (error) {
          const bad = broken();
          if (bad.length || attempt >= 3)
            throw new Error(`${error.message}\n${bad.join('\n')}`, { cause: error });
          log(`compose --wait gave up with nothing broken (attempt ${attempt}); waiting again`);
        }
      }
    },
    container: (service) => `${project}-${service}-1`,
    volume: (name) => `${project}_${name}`,
  };
}

/** psql inside the postgres container as the bootstrap superuser; returns unaligned, tuples-only output. */
export function psql(container, sql, db = 'plan') {
  return run(
    'docker',
    [
      'exec',
      '-i',
      container,
      'psql',
      '-U',
      'postgres',
      '-d',
      db,
      '-X',
      '-At',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: sql, quiet: true },
  );
}

/** Content fingerprint of every table: "<schema.table>\t<rows>\t<md5 of all rows in a stable order>". */
export function tableFingerprints(container, db = 'plan') {
  return psql(
    container,
    `SELECT format('%I.%I', schemaname, tablename) || E'\\t' ||
       (xpath('/row/c/text()', query_to_xml(format(
         'SELECT count(*) || '':'' || md5(coalesce(string_agg(t::text, ''|'' ORDER BY t::text), '''')) AS c FROM %I.%I t',
         schemaname, tablename), false, true, '')))[1]::text
     FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1;`,
    db,
  );
}

/**
 * Runs infrastructure/backup/{backup,restore}.sh in the backup image on the host network (it reaches PostgreSQL and
 * SeaweedFS on localhost like any operator host would). `work` is mounted at /work (destination, keys, textfile).
 */
export function backupImage(script, args, env, work, { expectFailure = false } = {}) {
  // The image stages its work in a folder of its own user; this run has the runner's uid, so it works in /tmp.
  const envArgs = Object.entries({ BACKUP_WORK_DIR: '/tmp', ...env }).flatMap(([k, v]) => [
    '-e',
    `${k}=${v}`,
  ]);
  const argv = [
    'run',
    '--rm',
    ...asRunner,
    '--network',
    'host',
    '-v',
    `${work}:/work`,
    ...envArgs,
    BACKUP_IMAGE,
    `/opt/plan-backup/${script}`,
    ...args,
  ];
  if (expectFailure) {
    log(`$ docker run ${BACKUP_IMAGE} ${script} ${args.join(' ')} (must fail)`);
    return tryRun('docker', argv);
  }
  return run('docker', argv, { capture: true });
}

// ---- long-running processes ------------------------------------------------------------------------------------

const children = [];
export async function startServer(name, cmd, args, { cwd, env }) {
  mkdirSync(logDir, { recursive: true });
  const file = join(logDir, `${name}-${children.length}.log`);
  const fd = openSync(file, 'w');
  log(`start ${name}: ${cmd} ${args.join(' ')} (log: ${file})`);
  const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', fd, fd], detached: true });
  closeSync(fd);
  const server = { name, child, file, exited: false };
  child.once('exit', (code) => Object.assign(server, { exited: true, code }));
  children.push(server);
  return server;
}

export async function stopServer(server) {
  if (!server || server.exited) return;
  try {
    process.kill(-server.child.pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
  const deadline = Date.now() + 20_000;
  while (!server.exited && Date.now() < deadline) await sleep(200);
  if (!server.exited) {
    try {
      process.kill(-server.child.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
    await sleep(500);
  }
  log(`stopped ${server.name}`);
}

export async function stopAll() {
  for (const s of children.splice(0)) await stopServer(s);
}

export function tailLogs() {
  for (const s of children) {
    if (existsSync(s.file)) {
      const lines = readFileSync(s.file, 'utf8').split('\n').slice(-40).join('\n');
      console.error(`--- tail of ${s.file}\n${lines}`);
    }
  }
}

export async function waitFor(name, url, { timeoutMs = 120_000, server, ready = true } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    if (server?.exited)
      throw new Error(`${name} exited early (code ${server.code}); see ${server.file}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'manual' });
      if (ready ? res.status === 200 : res.status < 500) return;
      last = `HTTP ${res.status}`;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await sleep(1000);
  }
  throw new Error(`${name} not ready at ${url} within ${timeoutMs / 1000}s (${last})`);
}

/** Polls `probe` until it returns a truthy value; returns that value. */
export async function eventually(what, probe, { timeoutMs = 90_000, intervalMs = 1000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await probe();
      if (last) return last;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${what} (last: ${JSON.stringify(last)})`);
}
