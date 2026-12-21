// Duration-balanced E2E sharding (used by scripts/e2e-stack.mjs in CI).
//
// Playwright's own `--shard=i/n` splits the ordered test list into n slices with the same NUMBER of tests. Our tests
// differ in cost by an order of magnitude (a serial auth journey takes 5-10 s per test, a matrix route check 0.5 s),
// so equal counts gave two shards 3-4x the work of the others. Instead, every shard lists ALL tests of a phase
// (`playwright test --list`), packs them into n shards by their recorded duration (scripts/e2e-timings.json), and runs
// only its own share through `--test-list`. Every shard computes the same plan, and the plan is checked to be an exact
// partition (each listed test is selected by exactly one shard) before anything runs, so no test can be dropped or
// run twice. Without a timings file the caller falls back to Playwright's `--shard`.
//
// Files whose tests may depend on each other (serial mode, beforeAll/afterAll) are never split: all their tests go to
// one shard, in their original order, exactly as Playwright keeps a serial group together.
//
// Refresh the timings (after the CI job "Merge E2E reports" of a full run):
//   gh run download <run-id> -n e2e-timings -D . && mv e2e-timings.json scripts/e2e-timings.json
// or build them from a merged JSON report: node scripts/e2e-shard.mjs timings <merged.json> scripts/e2e-timings.json
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SEP = ' \u203A ';

/** One line of a Playwright `--test-list` file: `[project] › file › describe › title`. */
export const testKey = (t) => `[${t.project}]${SEP}${t.file}${SEP}${t.titles.join(SEP)}`;

const relFile = (f) => f.replace(/\\/g, '/').replace(/^.*?tests\/e2e\//, '');

/** Flattens a Playwright JSON report (from `--list` or a real run) into tests in report order. */
export function testsFromJsonReport(report) {
  const out = [];
  const walk = (suite, titles, file) => {
    for (const spec of suite.specs ?? [])
      for (const t of spec.tests ?? [])
        out.push({
          project: t.projectName,
          file: relFile(spec.file ?? file),
          titles: [...titles, spec.title],
          // Mean over results: a repeated run (workflow_dispatch runs=2) merges several results per test.
          duration:
            (t.results ?? []).reduce((s, r) => s + (r.duration ?? 0), 0) /
            Math.max(1, (t.results ?? []).length),
          ran: (t.results ?? []).length > 0,
        });
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title], file);
  };
  // The top-level suites are files: their title is the path, not part of the test's title path.
  for (const fileSuite of report.suites ?? []) walk(fileSuite, [], fileSuite.file);
  return out;
}

/** A file is split across shards only when nothing in it can make one test depend on another. */
export const isAtomicSource = (src) =>
  /describe\.serial|mode:\s*['"](serial|default)['"]|beforeAll|afterAll/.test(src);

/**
 * Packs tests into `total` shards, longest unit first onto the least-loaded shard (deterministic: same input, same
 * plan on every shard). A unit is a whole file (listed as `[project] › file`, which selects all its tests) or, for a
 * file without inter-test dependencies, a single test. Returns { shards: lines[][], counts, loads: ms[] }.
 */
export function planShards(tests, timings, total, isAtomicFile) {
  const known = Object.values(timings);
  const median = known.length
    ? [...known].sort((a, b) => a - b)[Math.floor(known.length / 2)]
    : 1000;
  const byFile = new Map();
  for (const t of tests) {
    const k = `[${t.project}]${SEP}${t.file}`;
    if (!byFile.has(k)) byFile.set(k, []);
    byFile.get(k).push(t);
  }
  const units = [];
  for (const [line, group] of byFile) {
    const hits = group.map((t) => timings[testKey(t)]).filter((d) => typeof d === 'number');
    const fileAvg = hits.length ? hits.reduce((a, b) => a + b, 0) / hits.length : median;
    const est = (t) => timings[testKey(t)] ?? fileAvg;
    if (isAtomicFile(group[0].file))
      units.push({ line, n: group.length, cost: group.reduce((s, t) => s + est(t), 0) });
    else for (const t of group) units.push({ line: testKey(t), n: 1, cost: est(t) });
  }
  units.sort((a, b) => b.cost - a.cost || (a.line < b.line ? -1 : a.line > b.line ? 1 : 0));
  const shards = Array.from({ length: total }, () => []);
  const counts = Array(total).fill(0);
  const loads = Array(total).fill(0);
  for (const u of units) {
    let best = 0;
    for (let i = 1; i < total; i++) if (loads[i] < loads[best]) best = i;
    shards[best].push(u.line);
    counts[best] += u.n;
    loads[best] += u.cost;
  }
  return { shards, counts, loads };
}

/** Parses a test-list line exactly as Playwright's loadTestList does (tokens split on ›, trimmed). */
function parseLine(line) {
  const tokens = line.split('\u203A').map((x) => x.trim());
  const project = tokens[0].startsWith('[') ? tokens.shift().slice(1, -1) : undefined;
  return { project, file: tokens[0], titles: tokens.slice(1) };
}

/**
 * Proves the plan is an exact partition under Playwright's own `--test-list` matching (same project, same file, the
 * line's title path a prefix of the test's title path): every listed test is selected by exactly one shard. Throws
 * otherwise, and the caller then falls back to `--shard`.
 */
export function verifyPartition(tests, shards) {
  const parsed = shards.map((lines) => lines.map(parseLine));
  for (const t of tests) {
    let owners = 0;
    for (const lines of parsed)
      if (
        lines.some(
          (d) =>
            (d.project === undefined || d.project === t.project) &&
            d.file === t.file &&
            d.titles.length <= t.titles.length &&
            d.titles.every((x, i) => x === t.titles[i]),
        )
      )
        owners++;
    if (owners !== 1) throw new Error(`test selected by ${owners} shards: ${testKey(t)}`);
  }
}

// CLI: node scripts/e2e-shard.mjs timings <merged-report.json> <out.json>
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, input, output] = process.argv.slice(2);
  if (cmd !== 'timings' || !input || !output) {
    console.error('usage: node scripts/e2e-shard.mjs timings <merged-report.json> <out.json>');
    process.exit(2);
  }
  const tests = testsFromJsonReport(JSON.parse(readFileSync(input, 'utf8')));
  const timings = {};
  const perProject = {};
  for (const t of tests) {
    perProject[t.project] = (perProject[t.project] ?? 0) + 1;
    if (t.ran) timings[testKey(t)] = Math.max(100, Math.round(t.duration / 100) * 100);
  }
  const sorted = Object.fromEntries(
    Object.keys(timings)
      .sort()
      .map((k) => [k, timings[k]]),
  );
  writeFileSync(output, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`tests in the merged report: ${tests.length}`);
  for (const [p, n] of Object.entries(perProject).sort()) console.log(`  ${p}: ${n}`);
  console.log(`timings written for ${Object.keys(timings).length} tests -> ${output}`);
}
