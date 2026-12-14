#!/usr/bin/env node
// Dependency audit (task 4.8a): production dependencies only. Fails on any HIGH or CRITICAL advisory that is not in
// scripts/security/allowlist.json (with a reason and an unexpired date); moderate and low ones are reported.
//
//   node scripts/security/dependency-audit.mjs            runs `pnpm audit --prod --json`
//   node scripts/security/dependency-audit.mjs file.json  checks a saved report (tests)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

export function loadAllowlist(path = join(here, 'allowlist.json')) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** Returns { blocking, allowed, reported } for a `pnpm audit --json` report. */
export function evaluateAudit(report, allowlist, today = new Date().toISOString().slice(0, 10)) {
  const live = new Map(
    (allowlist.advisories ?? [])
      .filter((a) => a.reason && a.expires && a.expires >= today)
      .map((a) => [a.id, a]),
  );
  const blocking = [];
  const allowed = [];
  const reported = [];
  for (const adv of Object.values(report.advisories ?? {})) {
    const entry = {
      id: adv.github_advisory_id ?? String(adv.id),
      severity: adv.severity,
      module: adv.module_name,
      title: adv.title,
    };
    if (adv.severity !== 'high' && adv.severity !== 'critical') reported.push(entry);
    else if (live.has(entry.id) && live.get(entry.id).package === entry.module) allowed.push(entry);
    else blocking.push(entry);
  }
  return { blocking, allowed, reported };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  let raw;
  if (process.argv[2]) raw = readFileSync(process.argv[2], 'utf8');
  else {
    try {
      raw = execFileSync('pnpm', ['audit', '--prod', '--json'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        shell: process.platform === 'win32',
      });
    } catch (error) {
      raw = error.stdout; // pnpm audit exits non-zero when it finds anything
    }
  }
  const { blocking, allowed, reported } = evaluateAudit(JSON.parse(raw), loadAllowlist());
  for (const a of reported)
    console.log(`report  ${a.severity.padEnd(8)} ${a.module} ${a.id} ${a.title}`);
  for (const a of allowed)
    console.log(`allowed ${a.severity.padEnd(8)} ${a.module} ${a.id} (allowlisted)`);
  for (const a of blocking)
    console.log(`BLOCK   ${a.severity.padEnd(8)} ${a.module} ${a.id} ${a.title}`);
  if (blocking.length) {
    console.error(
      `dependency audit failed: ${blocking.length} high/critical advisories not allowlisted`,
    );
    process.exit(1);
  }
  console.log('dependency audit passed');
}
