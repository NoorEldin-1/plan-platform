# Testing

TDD: failing test first. A task is not done until its tests pass in CI. Seven mandatory layers:

1. **Unit (Vitest)**: domain rules, validators, calculators, state transitions, permission checks. Target >= 90% line coverage on `packages/*` and `modules/*` domain code.
2. **Integration (Vitest + real PostgreSQL + Valkey)**: repositories, RLS, migrations, outbox, queue consumers, API endpoints with every 400/401/403/404/409/422/429 path.
3. **Contract**: OpenAPI vs implementation; social/email/AI adapters vs test doubles.
4. **E2E (Playwright)**: every route, role, EN + AR (RTL), desktop + mobile, keyboard-only, light + dark.
5. **Security**: cross-tenant attempts on every resource (API, export, WebSocket, worker jobs); authz denial matrix per role.
6. **Accessibility**: axe-core on every page (WCAG 2.2 AA).
7. **Recovery**: migrate from clean DB, backup -> restore, restart with pending jobs.

Conventions: `*.test.ts` unit, `*.int.test.ts` integration, Playwright in `tests/e2e`. Fixtures and cross-tenant helpers in `packages/testing`. Test logs distinguish simulated from live results.

Commands: `pnpm test`, `pnpm test:int`, `pnpm test:e2e`.

Every phase ends with a Phase Gate mapping the acceptance scenarios.

## CI-first workflow (contributing)

Heavy verification runs on GitHub Actions, never on a developer machine. Locally you run only what is cheap and scoped to the files you touched: `eslint`, `prettier --check`, `tsc` for the package, and unit tests (`vitest run <file>`). Do not run Docker stacks, Testcontainers suites, Playwright or production builds locally. Push the branch and read the result instead:

```
gh run watch            # follow the run for the current branch
gh run view --log-failed
gh run download <id>    # blob reports, traces, service logs
```

What `.github/workflows/ci.yml` runs (on push to main and to version tags, pull requests to main, and manual dispatch; a newer push to the same ref cancels the older run):

- **static**: lint, format check, typecheck, unit tests with coverage.
- **integration**: matrix of `database`, `api` (3 shards by file via `vitest --shard`), `worker`, `packages` (notifications, storage, testing) and `acceptance`. Testcontainers on `ubuntu-latest`.
- **build**: one production build of the API, the worker and the web app in its two variants (with and without `NEXT_PUBLIC_ENABLE_DEV_TOOLS`), uploaded as the `build-output` artifact.
- **e2e**: 4 Playwright shards (`--shard=i/4`) per run. Each shard starts the real stack with `node scripts/e2e-stack.mjs` (`E2E_PREBUILT=1` reuses the build artifact): Postgres, Valkey, Keycloak, SeaweedFS S3, ClamAV, Mailpit, API and worker (`/ready` must probe the database, Valkey, the object store and the virus scanner). Retries are 0, skipped tests fail the run, and a flaky test fails the run. Child processes log to files under `test-results/e2e-stack/`, never to pipes (an undrained pipe blocked the worker after about 21 minutes).
- **e2e-report**: merges the shard blob reports into one HTML report (`playwright-report` artifact), prints the total test count per project, and uploads `e2e-timings` (per-test durations).
- **Shard balancing**: shards are cut by recorded duration, not by test count. Each shard lists every test of a phase, packs them by the durations in `scripts/e2e-timings.json` (longest first onto the least-loaded shard; files with serial mode or `beforeAll`/`afterAll` stay whole on one shard) and runs its share through `--test-list`. Every shard computes the same plan and checks it is an exact partition (each test selected by exactly one shard) before running; without a timings file, or if the check fails, it falls back to `--shard=i/n`. New tests are estimated from their file's average. Refresh the file from a full run when the suite drifts: `gh run download <run-id> -n e2e-timings` and commit it as `scripts/e2e-timings.json`.
- **gate**: the single required check for branch protection; green only if every job above succeeded.

E2E and the build are skipped only when every changed file is documentation (`docs/`, `design/`, `*.md`); any code change runs them.

Phase gate: start the workflow manually (`gh workflow run ci.yml --ref <branch> -f runs=2`). The whole E2E matrix is run twice and any failure or flake fails the gate.

Caches: pnpm store, Turborepo (`.turbo`), Next build cache, the Playwright browser, and the Docker images of the dev stack (including the ClamAV image with its signature database).

The old local lock file (`C:/tmp/plan-e2e.lock`) is retired: there is no local full E2E run to guard.

## Draft fast mode vs the full gate

The same workflow runs in two modes, chosen by the `changes` job (`mode` output):

- **Fast mode**: only for a pull request that is still a draft. `static` always runs. Integration jobs run only for the affected areas, the build and E2E run only when specs are selected, and E2E uses 2 shards when the specs are narrowed, or the full 12 when every spec must run (the whole suite on 2 shards runs past the 30-minute job timeout). `scripts/ci-plan.mjs` makes the choice from the changed files.
- **Full mode**: everything else: non-draft PRs, the `ready_for_review` event, pushes to main, tags and `workflow_dispatch` (with the `runs` input). All suites, 12 E2E shards (the serial auth phase dominates a shard, so more shards cut wall time), no narrowing. On a pull request, the three packaging jobs (`prod-like`, `recovery` and the Trivy image scan inside `security-audit`) run only when the PR touches packaging-relevant files (`isInfra` in `scripts/ci-plan.mjs`: infrastructure, deploy/security scripts, recovery tests, workflows, migrations, Dockerfiles, package manifests and the lockfile); pushes to main, tags and manual runs always run them. Nothing about it changed: no retries, no raised timeouts, no skipped tests.

Fast-mode selection rules (anything unclear runs everything):

- `apps/api` runs the 3 api shards. `packages/*` runs api, worker and `packages` (plus `database` for `packages/database`). `apps/worker` runs worker. `tests/acceptance` runs acceptance.
- Schema, migrations, `.github/`, `scripts/`, `infrastructure/`, any `package.json`, the lockfile, turbo, tsconfig, vitest, playwright and eslint config, or an unknown path: all integration suites and all E2E specs.
- E2E runs the changed `*.spec.ts` files plus the specs of every touched route folder under `apps/web/src/app` (matched by spec file name, spec folder, or a quoted `/route` in the spec). Layouts, nav, messages, components, ui, lib, shared test helpers, a route with no matching spec, and `packages/ui|validation|types|permissions` run ALL specs.
- Documentation-only changes run `static` only. `apps/api`, `apps/worker`, `packages/database|auth|storage`, root infra files and any unknown path run ALL specs. `acceptance` also runs for api, worker and package changes. The cancellation of the draft run by `ready_for_review` relies on the shared concurrency group.

The `CI gate` job is the only required check and it can never be green in fast mode: it fails with the message "DRAFT pull request run in FAST mode". Draft results are reported by a separate job, `Draft FAST checks (affected tests only, NOT the merge gate)`, which must not be made required. Marking the PR ready for review triggers a full run that cancels the draft run; merging needs that full run to be green.

The gate also asks the API for the PR's current draft state (not the frozen event payload), so re-running an old full run cannot turn a PR that went back to draft green. `static` and `integration` must always be `success`; build and E2E may be skipped only for documentation-only changes.
