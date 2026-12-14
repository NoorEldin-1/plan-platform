# Release evidence: v1.0.0

Status: **DRAFT**. This file is filled in by the final release gate. Sections marked _pending_ are completed once every
release change has merged and the full gate run is green.

## 1. Summary

| Item                     | Value     |
| ------------------------ | --------- |
| Release                  | v1.0.0    |
| Release commit           | _pending_ |
| Previous release         | v0.2.0    |
| Gate CI run (`runs=2`)   | _pending_ |
| Performance run          | _pending_ |
| Overall result           | _pending_ |

## 2. Acceptance scenarios

All nine acceptance scenarios run as automated suites. API-level suites live in `tests/acceptance/`
(`pnpm test:acceptance`, the `Integration (acceptance)` CI job); browser journeys live in `tests/e2e/acceptance/` and
`tests/e2e/matrix/`.

| Scenario                     | Suite(s)                                                                                         | Result    |
| ---------------------------- | ------------------------------------------------------------------------------------------------ | --------- |
| Organization and access      | `organization-access.acceptance.test.ts`, security suite                                         | _pending_ |
| Invitations                  | `invitations.acceptance.test.ts`, `tests/e2e/invitations/`                                       | _pending_ |
| Roles and authority          | `roles-authority.acceptance.test.ts`                                                             | _pending_ |
| Time and workload            | `time-workload.acceptance.test.ts`                                                               | _pending_ |
| Dashboards and reports       | `dashboards-reports.acceptance.test.ts`                                                          | _pending_ |
| Metrics                      | `metrics.acceptance.test.ts`                                                                     | _pending_ |
| Content and publishing       | `content-publishing.acceptance.test.ts`, `tests/e2e/acceptance/social-demo.spec.ts`              | _pending_ |
| Automation and AI            | `automation.acceptance.test.ts`, `automation-ai.acceptance.test.ts`                              | _pending_ |
| Frontend and recovery        | `tests/e2e/matrix/`, `tests/e2e/acceptance/`, prod-like install job, recovery drill job          | _pending_ |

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
| Installation from a clean checkout                | prod-like CI job: _pending_                                              |
| Migration from clean and upgrade from v0.2.0      | _pending_                                                                |
| Backup restore, restart with pending jobs         | recovery drill CI job: _pending_                                         |

## 3. Test counts

_pending_: unit, integration, acceptance, E2E (per project), matrix cells, axe checks.

## 4. Security

_pending_: penetration suite result and the status of every finding (closed, or accepted risk with owner sign-off).

## 5. Performance

_pending_: measured values against the documented targets.

## 6. Readiness status

Integrations that need owner-provided accounts or infrastructure are wired, configured by environment and tested
against local doubles. Activation steps are in [integrations.md](integrations.md).

| Item                         | Status    |
| ---------------------------- | --------- |
| Production server            | _pending_ |
| Real LLM provider keys       | _pending_ |
| MFA / SSO                    | _pending_ |
| Backup destination           | _pending_ |
| Alert routes                 | _pending_ |
| Search backend in production | _pending_ |
| Social provider webhooks     | _pending_ |
| RTO / RPO targets            | _pending_ |

## 7. Migration notes

_pending_

## 8. Known limitations

_pending_

## 9. Rollback

_pending_: see [deployment.md](deployment.md) for the procedure; this section records the verified steps for v1.0.0.
