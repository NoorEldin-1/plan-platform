# Test Evidence

Status: skeleton. Filled from CI run ids at release time; every figure must come from a linked run.

## How to fill

For each row, record the GitHub Actions run id of the commit that is released, the job result and the artifact name. Download artifacts with `gh run download <id>`.

## Release under test

- Version: TODO
- Commit: TODO
- Full-gate CI run id (2 repetitions of the E2E matrix): TODO

## Suites

- Static (lint, format, typecheck, unit): run id TODO, result TODO, coverage artifact `coverage`.
- Integration (Testcontainers, cross-tenant and every 4xx path): run id TODO, shards TODO, count TODO.
- End-to-end (real stack, EN and AR, desktop and mobile, axe): run id TODO, shards TODO, count TODO, skipped 0.
- Monitoring assets (promtool, amtool, dashboards): run id TODO.
- OpenAPI and ERD drift checks: run id TODO.
- Documentation checks: run id TODO.
- Security: CI jobs `security-audit` (dependency audit, licenses, secret scan, image scan) and `security` (cross-tenant penetration suite, results uploaded as the `security-results` artifact).
- Performance: k6 results and thresholds in `performance.md` (workflow `perf.yml`, GitHub-hosted runners).
- Production build and smoke test: CI job `prod-like` (production images, prod compose behind nginx with TLS, smoke tests, E2E subset, upgrade and rollback).
- Restore drill: CI job `recovery` (`tests/recovery/drill.mjs` and `upgrade-drill.mjs`).

## Phase acceptance

Phase 2 traceability: `docs/phase-2-acceptance.md`. TODO: Phase 3 and Phase 4 acceptance links.

## Migration notes and rollback

See `docs/installation.md` and `docs/runbook.md`. TODO: final list of migrations in the release.
