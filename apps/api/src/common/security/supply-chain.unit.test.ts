import { describe, expect, it } from 'vitest';
// @ts-expect-error -- plain ESM scripts without type declarations (run by CI as `node scripts/security/*.mjs`)
import { evaluateAudit, loadAllowlist } from '../../../../../scripts/security/dependency-audit.mjs';
// @ts-expect-error -- see above
import * as licenseCheck from '../../../../../scripts/security/license-check.mjs';

// Task 4.8a: the policy logic of the CI supply-chain checks (dependency audit with an allowlist, license policy).

const advisory = (id: string, severity: string, module = 'pkg') => ({
  github_advisory_id: id,
  severity,
  module_name: module,
  title: `${id} title`,
});

describe('dependency audit policy', () => {
  const allowlist = {
    advisories: [
      { id: 'GHSA-live', package: 'effect', reason: 'r', expires: '2099-01-01' },
      { id: 'GHSA-old', package: 'pkg', reason: 'r', expires: '2020-01-01' },
      { id: 'GHSA-noreason', package: 'pkg', expires: '2099-01-01' },
    ],
  };

  it('blocks high and critical advisories unless allowlisted with a reason and an unexpired date', () => {
    const report = {
      advisories: {
        1: advisory('GHSA-live', 'high', 'effect'),
        2: advisory('GHSA-old', 'critical'),
        3: advisory('GHSA-noreason', 'high'),
        4: advisory('GHSA-new', 'high'),
        5: advisory('GHSA-mod', 'moderate'),
        6: advisory('GHSA-live', 'high', 'other-package'),
      },
    };
    const r = evaluateAudit(report, allowlist, '2026-12-14');
    expect(r.allowed.map((a: { id: string }) => a.id)).toEqual(['GHSA-live']);
    expect(r.blocking.map((a: { id: string }) => a.id).sort()).toEqual(
      ['GHSA-live', 'GHSA-new', 'GHSA-noreason', 'GHSA-old'].sort(),
    );
    expect(r.reported.map((a: { id: string }) => a.id)).toEqual(['GHSA-mod']);
  });

  it('the committed allowlist documents every entry', () => {
    const list = loadAllowlist();
    for (const a of list.advisories) {
      expect(a.reason.length).toBeGreaterThan(20);
      expect(a.expires).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    for (const p of list.licenses.packages) expect(p.reason.length).toBeGreaterThan(20);
  });
});

describe('license policy', () => {
  const policy = {
    allowed: ['MIT', 'Apache-2.0', 'ISC'],
    packages: [
      { pattern: '^@img/sharp-', license: 'LGPL-3.0-or-later', reason: 'r', expires: '2099-01-01' },
    ],
  };

  it('evaluates SPDX expressions (AND needs all parts, OR one)', () => {
    expect(licenseCheck.licenseAllowed('MIT', policy.allowed)).toBe(true);
    expect(licenseCheck.licenseAllowed('(MIT OR GPL-3.0)', policy.allowed)).toBe(true);
    expect(licenseCheck.licenseAllowed('MIT AND GPL-3.0', policy.allowed)).toBe(false);
    expect(licenseCheck.licenseAllowed('MIT and ISC', policy.allowed)).toBe(true);
  });

  it('blocks copyleft and unknown licenses outside the package exceptions', () => {
    const violations = licenseCheck.evaluateLicenses(
      {
        MIT: [{ name: 'a' }],
        'AGPL-3.0': [{ name: 'evil' }],
        Unknown: [{ name: 'mystery' }],
        'Apache-2.0 AND LGPL-3.0-or-later': [
          { name: '@img/sharp-linux-x64' },
          { name: 'not-sharp' },
        ],
      },
      policy,
      '2026-12-14',
    );
    expect(violations).toEqual([
      { name: 'evil', license: 'AGPL-3.0' },
      { name: 'mystery', license: 'Unknown' },
      { name: 'not-sharp', license: 'Apache-2.0 AND LGPL-3.0-or-later' },
    ]);
  });
});
