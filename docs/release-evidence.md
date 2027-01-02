# Release evidence: v1.0.0

Status: **FINAL** (2026-12-14). Filled in from the full gate run below.

## 1. Summary

| Item                     | Value     |
| ------------------------ | --------- |
| Release                  | v1.0.0    |
| Release commit           | `90346c1` |
| Previous release         | v0.2.0    |
| Gate CI run (`runs=2`)   | [49359302805](https://github.com/NoorEldin-1/plan-platform/actions/runs/49359302805): every job green, both E2E repetitions, no flaky test |
| Performance run          | [49345963639](https://github.com/NoorEldin-1/plan-platform/actions/runs/49345963639): writes met, reads missed (section 5) |
| Overall result           | Released with one known limitation (read p95, section 5) |

## 2. Acceptance scenarios

All nine acceptance scenarios run as automated suites. API-level suites live in `tests/acceptance/`
(`pnpm test:acceptance`, the `Integration (acceptance)` CI job); browser journeys live in `tests/e2e/acceptance/` and
`tests/e2e/matrix/`.

| Scenario                     | Suite(s)                                                                                         | Result    |
| ---------------------------- | ------------------------------------------------------------------------------------------------ | --------- |
| Organization and access      | `organization-access.acceptance.test.ts`, security suite                                         | Passed    |
| Invitations                  | `invitations.acceptance.test.ts`, `tests/e2e/invitations/`                                       | Passed    |
| Roles and authority          | `roles-authority.acceptance.test.ts`                                                             | Passed    |
| Time and workload            | `time-workload.acceptance.test.ts`                                                               | Passed    |
| Dashboards and reports       | `dashboards-reports.acceptance.test.ts`                                                          | Passed    |
| Metrics                      | `metrics.acceptance.test.ts`                                                                     | Passed    |
| Content and publishing       | `content-publishing.acceptance.test.ts`, `tests/e2e/acceptance/social-demo.spec.ts`              | Passed    |
| Automation and AI            | `automation.acceptance.test.ts`, `automation-ai.acceptance.test.ts`                              | Passed    |
| Frontend and recovery        | `tests/e2e/matrix/`, `tests/e2e/acceptance/`, prod-like install job, recovery drill job          | Passed    |

### Automation and AI

| Criterion                                                            | Test                       |
| -------------------------------------------------------------------- | -------------------------- |
| Example workflow, approval request deduplicated, reviewer notified   | AU-1                       |
| Event replay only through the audited action; no step done twice     | AU-2                       |
| Loop prevention (A -> B -> A blocked and recorded)                   | AU-3                       |
| Duplicate webhook accepted once; payloads untrusted                  | AU-4                       |
| Feature switched off refuses AI per tenant                           | AI-1                       |
| External providers need the flag and the tenant policy; denials audited | AI-2                    |
| Monthly token budget enforced                                        | AI-3                       |
| Only the policy holder manages the policy and reads usage            | AI-4                       |
| Every AI request audited with metadata only, per tenant              | AI-5                       |
| Retention 0 keeps no prompt or output                                | AI-6                       |
| Scoped retrieval (answers only from content the user may read)       | `apps/api/src/modules/ai/ai.http.int.test.ts` "knowledge retrieval" (readable-only results, restricted chunks never surface, injected instructions never execute) |

### Frontend and recovery

| Criterion                                         | Evidence                                                                 |
| ------------------------------------------------- | ------------------------------------------------------------------------ |
| Every route x every role (access outcome)         | `tests/e2e/matrix/access.spec.ts`                                        |
| Every route in EN/AR x desktop/phone, light/dark, axe | `tests/e2e/matrix/combos.spec.ts`                                    |
| Route inventory complete (fails on an unlisted route) | `tests/e2e/matrix/inventory.spec.ts`                                 |
| Keyboard-only core journey, all four combinations | `tests/e2e/matrix/journeys.spec.ts`                                      |
| Business journeys in all four combinations        | `tests/e2e/acceptance/`                                                  |
| Installation from a clean checkout                | prod-like CI job: passed in the gate run                                |
| Migration from clean and upgrade from v0.2.0      | prod-like CI job (clean install) and the production upgrade from v0.2.0 on 2026-12-14 (10 migrations, smoke passed) |
| Backup restore, restart with pending jobs         | recovery drill CI job: passed in the gate run                          |

## 3. Test counts

From gate run [49359302805](https://github.com/NoorEldin-1/plan-platform/actions/runs/49359302805):

- Lint, format, typecheck and unit: 5,267 tests.
- Integration: API 1,599 (three shards), database 435, worker 127, packages 30.
- Acceptance (API level): 286 tests.
- Penetration suite: 2,899 tests.
- E2E: 1,938 tests per repetition across 12 shards (all projects, including the matrix: every route x every role, and EN/AR x desktop/phone x light/dark with axe checks), run twice with no failure and no flaky test.
- Prod-like: 26 packaging tests and a 10-test E2E subset against the production images.

## 4. Security

The cross-tenant penetration suite (2,899 tests: every API operation for four kinds of outsider, RLS probes on every tenant table, realtime events, worker jobs replayed with a foreign organization) passed with no cross-tenant leak. The two low findings of the early pass (permission checked after input validation on invitations; 422 instead of 404 for a foreign brand id) are closed. Open items are listed in `security.md` (Known limitations).

## 5. Performance

Run 49345963639 on the representative dataset (500 members, 2,000 projects, 200,000 tasks, 1,000,000 audit rows, about 47 requests/s):

- Writes p95 284.8 ms against 600 ms: met.
- Reads p95 336.1 ms against 300 ms: **missed**. Reads met the target in one of three runs (`performance.md`). The cause is global search over tasks (p95 546 ms): ILIKE over 200,000 rows, where no index is usable under row-level security. Serving task search from Meilisearch for large organizations is the open fix (`known-limitations.md`).
- Errors below 1%.

## 6. Readiness status

Integrations that need owner-provided accounts or infrastructure are wired, configured by environment and tested
against local doubles. Activation steps are in [integrations.md](integrations.md).

| Item                         | Status    |
| ---------------------------- | --------- |
| Production server | Deployed (plane.autoaimagix.com, 90346c1, smoke passed) |
| Real LLM provider keys | READY-PENDING (owner keys) |
| MFA / SSO | Wired; MFA enforcement off until the owner turns it on |
| Backup destination | Active since 2027-01-02: every set is encrypted with a public key and fetched hourly by a different host (pull, 30 days kept) |
| Production restore | 2027-01-02, set `20270102T112716Z`, from the off-site copy, isolated: restore 10 s (31 s with set-up and clean-up), row counts equal, 216 of 216 objects |
| Alert routes | Active since 2027-01-02: e-mail from a watcher on the server and one on a different host (`infrastructure/ops`); alert and recovery tested for disk, site and backup age |
| Search backend in production | PostgreSQL full-text; Meilisearch optional, off |
| Social provider webhooks | READY-PENDING (owner provider apps) |
| RTO / RPO targets | Proposed 2 h / 24 h; drilled in CI, and on the production data on 2027-01-02 |

## 7. Migration notes

Ten expand-only migrations after v0.2.0 (AI features, performance indexes including the `audit_logs` project reference, social inbox, task templates, competitor tracking, project health override, legal holds, daily reports and summaries, AI proposal retention). None is a contract migration, so the previous image keeps working on the new schema. Production applied them on 2026-12-14 after the mandatory pre-deploy backup.

## 8. Known limitations

See [known-limitations.md](known-limitations.md). The release-relevant ones: read p95 above target on the largest dataset (section 5), live provider checks pending owner accounts, and no API path yet to invite a brand-new client at project scope.

## 9. Rollback

`scripts/deploy/rollback.sh` returns to the previous image tag; the schema stays (expand-only). The automatic rollback ran in production on 2026-12-14 when the first deploy attempt found ClamAV unhealthy: it restored bf4e51c without data loss. After ClamAV was fixed (PR #64) the deploy of 90346c1 passed. Procedure: [deployment.md](deployment.md).
