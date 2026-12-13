/* global __ENV */
// The perf dataset is deterministic (scripts/perf/seed-sql.mjs): ids are md5('perf:<kind>:<org>:<n>') read as a
// uuid, so the load test derives the rows it touches without listing them first.
import crypto from 'k6/crypto';

const PROJECTS = Number(__ENV.PERF_PROJECTS || 2000);
const TASKS_PER_PROJECT = Number(__ENV.PERF_TASKS_PER_PROJECT || 100);

export function perfId(kind, n, org = 'a') {
  const h = crypto.md5(`perf:${kind}:${org}:${n}`, 'hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** A writable (non-archived: p % 20 <> 0) project number. */
export function projectNo(seed) {
  let p = 1 + (seed % PROJECTS);
  if (p % 20 === 0) p = p === PROJECTS ? 1 : p + 1;
  return p;
}

/** A live, editable task of project p: numbers ending in 1, 2 or 7 are todo / in_progress (never deleted). */
export function taskNo(seed) {
  const tens = seed % Math.max(1, Math.floor(TASKS_PER_PROJECT / 10));
  return tens * 10 + [1, 2, 7][seed % 3];
}

export const projectId = (p) => perfId('project', p);
export const taskId = (p, n) => perfId('task', p * 100000 + n);
