#!/usr/bin/env node
// License check (task 4.8a): every production dependency must carry an allowed license (an SPDX expression whose
// every part is allowed), or be an allowlisted package with a reason and an unexpired date.
//
//   node scripts/security/license-check.mjs            runs `pnpm licenses list --prod --json`
//   node scripts/security/license-check.mjs file.json  checks a saved report (tests)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** Splits `A AND B`, `(A OR B)`, `A and B` into SPDX ids. OR needs one allowed part; AND needs all. */
export function licenseAllowed(expression, allowed) {
  const clean = expression.replace(/[()]/g, ' ').trim();
  if (/\s+OR\s+/i.test(clean))
    return clean.split(/\s+OR\s+/i).some((p) => licenseAllowed(p, allowed));
  return clean
    .split(/\s+AND\s+/i)
    .map((p) => p.trim())
    .every((p) => allowed.includes(p));
}

export function evaluateLicenses(report, policy, today = new Date().toISOString().slice(0, 10)) {
  const exceptions = (policy.packages ?? []).filter((p) => p.reason && p.expires >= today);
  const violations = [];
  for (const [license, packages] of Object.entries(report)) {
    if (licenseAllowed(license, policy.allowed)) continue;
    for (const pkg of packages) {
      const ok = exceptions.some(
        (e) =>
          new RegExp(e.pattern).test(pkg.name) &&
          license
            .split(/\s+(?:AND|OR)\s+/i)
            .every((p) => p === e.license || policy.allowed.includes(p)),
      );
      if (!ok) violations.push({ name: pkg.name, license });
    }
  }
  return violations;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const raw = process.argv[2]
    ? readFileSync(process.argv[2], 'utf8')
    : execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        shell: process.platform === 'win32',
      });
  const policy = JSON.parse(readFileSync(join(here, 'allowlist.json'), 'utf8')).licenses;
  const violations = evaluateLicenses(JSON.parse(raw), policy);
  for (const v of violations) console.log(`BLOCK ${v.license}: ${v.name}`);
  if (violations.length) {
    console.error(`license check failed: ${violations.length} package(s) outside the policy`);
    process.exit(1);
  }
  console.log('license check passed');
}
