import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root. */
export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Production TypeScript sources under `dir` (tests, testing helpers and generated code excluded). */
export function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (['node_modules', 'dist', 'generated', 'testing', '__tests__'].includes(e.name))
          continue;
        walk(p);
      } else if (e.name.endsWith('.ts') && !/\.(test|spec|d)\.ts$/.test(e.name)) out.push(p);
    }
  };
  walk(join(ROOT, dir));
  return out.sort();
}

export const rel = (p: string): string => relative(ROOT, p).replace(/\\/g, '/');
const read = (p: string): string => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

// ---------------------------------------------------------------------------------------------------------------
// Realtime: every place that addresses a Socket.IO room
// ---------------------------------------------------------------------------------------------------------------

/** Files that build the rooms / deliver them (the realtime infrastructure itself). */
const REALTIME_INFRA = new Set([
  'apps/api/src/realtime/realtime.gateway.ts',
  'apps/api/src/realtime/realtime.service.ts',
  'packages/notifications/src/realtime.ts',
]);

/**
 * `<file> <builder>(<resource type expression>)` for every `realtimeRooms.<builder>(` call in production code:
 * a producer that publishes to a room. The type expression is the literal text of the second argument of
 * `realtimeRooms.resource(...)` (a literal, a constant or a column).
 */
export function realtimeProducers(): string[] {
  const out = new Set<string>();
  for (const f of [...sourceFiles('apps'), ...sourceFiles('packages')]) {
    const file = rel(f);
    if (REALTIME_INFRA.has(file)) continue;
    const src = read(f);
    for (const m of src.matchAll(/realtimeRooms\.(org|user|resource)\(([^;]*?)\)/g)) {
      const args = m[2]!.split(',').map((s) => s.trim());
      out.add(m[1] === 'resource' ? `${file} resource(${args[1] ?? '?'})` : `${file} ${m[1]}`);
    }
  }
  return [...out].sort();
}

// ---------------------------------------------------------------------------------------------------------------
// Jobs: the worker's periodic jobs, the outbox handler factories and API-side runners
// ---------------------------------------------------------------------------------------------------------------

/** Members of the worker's `WorkerRuntime` interface that are jobs (everything but the plumbing). */
export function workerRuntimeJobs(): string[] {
  const src = read(join(ROOT, 'apps/worker/src/runtime.ts'));
  const body = /export interface WorkerRuntime \{([\s\S]*?)\n\}/.exec(src)?.[1] ?? '';
  const plumbing = new Set(['registry', 'checks', 'sampleMetrics', 'stop']);
  return [...body.matchAll(/^\s+(?:readonly )?(\w+)[(:]/gm)]
    .map((m) => m[1]!)
    .filter((k) => !plumbing.has(k))
    .sort();
}

/** `create...Handler` factories registered on the worker's outbox HandlerRegistry. */
export function workerHandlerFactories(): string[] {
  const src = read(join(ROOT, 'apps/worker/src/runtime.ts'));
  return [
    ...new Set([...src.matchAll(/register\(\s*(create\w+Handler)\(/g)].map((m) => m[1]!)),
  ].sort();
}

/** Classes in the API that run background work on a timer (`async tick(`): in-process job runners. */
export function apiRunners(): string[] {
  const out: string[] = [];
  for (const f of sourceFiles('apps/api/src')) {
    const src = read(f);
    if (!/\n\s+async tick\(/.test(src)) continue;
    for (const m of src.matchAll(/export class (\w+)/g)) out.push(`${rel(f)} ${m[1]}`);
  }
  return out.sort();
}
