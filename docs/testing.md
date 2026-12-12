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
- **e2e-report**: merges the shard blob reports into one HTML report (`playwright-report` artifact).
- **gate**: the single required check for branch protection; green only if every job above succeeded.

E2E and the build are skipped only when every changed file is documentation (`docs/`, `design/`, `*.md`); any code change runs them.

Phase gate: start the workflow manually (`gh workflow run ci.yml --ref <branch> -f runs=2`). The whole E2E matrix is run twice and any failure or flake fails the gate.

Caches: pnpm store, Turborepo (`.turbo`), Next build cache, the Playwright browser, and the Docker images of the dev stack (including the ClamAV image with its signature database).

The old local lock file (`C:/tmp/plan-e2e.lock`) is retired: there is no local full E2E run to guard.
