# Testing

TDD: failing test first. A task is not done until its tests pass in CI. Seven mandatory layers (PLAN.md 1.3):

1. **Unit (Vitest)**: domain rules, validators, calculators, state transitions, permission checks. Target >= 90% line coverage on `packages/*` and `modules/*` domain code.
2. **Integration (Vitest + real PostgreSQL + Valkey)**: repositories, RLS, migrations, outbox, queue consumers, API endpoints with every 400/401/403/404/409/422/429 path.
3. **Contract**: OpenAPI vs implementation; social/email/AI adapters vs test doubles.
4. **E2E (Playwright)**: every route, role, EN + AR (RTL), desktop + mobile, keyboard-only, light + dark.
5. **Security**: cross-tenant attempts on every resource (API, export, WebSocket, worker jobs); authz denial matrix per role.
6. **Accessibility**: axe-core on every page (WCAG 2.2 AA).
7. **Recovery**: migrate from clean DB, backup -> restore, restart with pending jobs.

Conventions: `*.test.ts` unit, `*.int.test.ts` integration, Playwright in `tests/e2e`. Fixtures and cross-tenant helpers in `packages/testing`. Test logs distinguish simulated from live results.

Commands: `pnpm test`, `pnpm test:int`, `pnpm test:e2e`.

Every phase ends with a Phase Gate mapping the spec p.17 acceptance scenarios.
