// Release gate: passes only when the "CI gate" check of GitHub Actions succeeded for exactly this commit.
//   node scripts/deploy/verify-github-gate.mjs <full commit sha>
// All heavy verification runs on GitHub (.github/workflows/ci.yml). This ties the commit that is about to be deployed to
// that run: unit, integration, cross-tenant suite, dependency audit, image scan, E2E. The repository is public, so no
// token is needed. Waits while the run is queued or running; anything that is not a success fails.
import { fileURLToPath } from 'node:url';

const REPO = process.env.GITHUB_GATE_REPO ?? 'NoorEldin-1/plan-platform';
const CHECK = 'CI gate';

/**
 * The newest run decides, so a re-run after a failure counts and an older success never hides a later failure.
 * @param {{ name: string, status: string, conclusion: string | null, started_at: string, head_sha: string,
 *   app?: { slug?: string } }[]} checkRuns
 * @param {string} sha
 * @returns {'pass' | 'wait' | 'fail'} `wait` also when there is no run yet
 */
export function gateVerdict(checkRuns, sha) {
  const runs = checkRuns
    .filter((r) => r.name === CHECK && r.head_sha === sha && r.app?.slug === 'github-actions')
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  const newest = runs[0];
  if (!newest || newest.status !== 'completed') return 'wait';
  return newest.conclusion === 'success' ? 'pass' : 'fail';
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls until there is a verdict or the time is up (no run, or a run that never ends, is a failure). */
export async function waitForGate(sha, { load, timeoutMs, pollMs, sleep = pause, now = Date.now }) {
  const deadline = now() + timeoutMs;
  for (;;) {
    const verdict = gateVerdict(await load(sha), sha);
    if (verdict !== 'wait') return verdict;
    if (now() + pollMs > deadline) return 'fail';
    await sleep(pollMs);
  }
}

async function loadCheckRuns(sha) {
  const query = `check_name=${encodeURIComponent(CHECK)}&per_page=100`;
  const res = await fetch(
    `https://api.github.com/repos/${REPO}/commits/${sha}/check-runs?${query}`,
    {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'plan-release-gate' },
    },
  );
  // 404/422: GitHub does not know this commit, so nothing has tested it. Rate limits and outages are waited out.
  if (res.status === 404 || res.status === 422)
    throw new Error(`GitHub does not know commit ${sha}`);
  if (!res.ok) {
    console.log(`GitHub answered ${res.status}; trying again`);
    return [];
  }
  return (await res.json()).check_runs ?? [];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const sha = process.argv[2] ?? '';
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    console.error('usage: verify-github-gate.mjs <full commit sha>');
    process.exit(1);
  }
  try {
    const verdict = await waitForGate(sha, {
      load: loadCheckRuns,
      timeoutMs: 30 * 60_000,
      pollMs: 60_000,
    });
    console.log(`${CHECK} for ${sha}: ${verdict}`);
    process.exit(verdict === 'pass' ? 0 : 1);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
