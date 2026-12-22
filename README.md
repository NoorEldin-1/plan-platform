# Plane

Plane is a standalone, multi-tenant, self-hostable work management platform with English and Arabic (RTL) interfaces. Tagline: "Plan. Manage. Execute. Grow."

Modules:

- **Plane Work** - organizations, departments, teams, projects, tasks, views, time, timesheets, capacity, client portal.
- **Plane Flow** - reusable approval workflows, notifications, audit, event-driven automation.
- **Plane Studio** - brands, campaigns, content, media, approvals, social accounts, scheduling, publishing, analytics.
- **Plane Intelligence** - executive dashboards, goals/OKRs, reporting, knowledge search, permission-aware AI.

Reference documents: `design/reference/plan-reference.html` (UI reference) and `docs/adr/` (architecture decisions).

## Repo layout

```
apps/web          Next.js UI (EN/AR, Tailwind, shadcn/ui)
apps/api          NestJS REST API (/api/v1, OpenAPI)
apps/worker       BullMQ consumers, outbox dispatcher, schedulers
packages/         database, auth, permissions, ui, types, validation,
                  api-client, workflow-engine, social-connectors,
                  notifications, ai-sdk, testing
infrastructure/   docker compose, nginx, keycloak realm, monitoring
design/reference/ frontend design reference (source of truth for UI)
docs/             PRD, architecture, ERD, ADRs, guides
tests/            cross-module and e2e tests
```

## Prerequisites

Node 22 (see `.nvmrc`), pnpm 9.15.0, Docker (with Compose).

## Quickstart

```
pnpm install --frozen-lockfile
cp .env.example .env      # local-only development secrets
pnpm dev:up               # Postgres, Valkey, Keycloak, SeaweedFS, Mailpit
pnpm db:migrate           # run migrations (migration role)
pnpm db:seed              # two demo orgs, default roles, synthetic users
pnpm dev                  # web :3000, api :4000, worker health :4100
pnpm test                 # unit tests
```

Other scripts: `pnpm lint`, `pnpm typecheck`, `pnpm test:int` (needs Docker), `pnpm test:e2e`, `pnpm build`, `pnpm format`, `pnpm dev:down`.

Local ports: web 3000, api 4000, worker health 4100, Postgres 5432, Valkey 6379, Keycloak 8080, SeaweedFS S3 8333, Mailpit SMTP 1025 / UI 8025.

## Status

Changes are tracked in `CHANGELOG.md`. Architecture decisions are in `docs/adr/`.

## Documentation

- Installation and upgrade: `docs/installation.md`; deployment: `docs/deployment.md`
- User guide: `docs/user-guide.md` (English), `docs/user-guide.ar.md` (Arabic)
- Administrator guide: `docs/admin-guide.md`; runbook: `docs/runbook.md`
- Architecture, ERD, RBAC matrix, workflows, design system: `docs/architecture.md`, `docs/erd.md`, `docs/rbac-matrix.md`, `docs/workflows.md`, `docs/design-system.md`
- Integrations and readiness: `docs/integrations.md`; security: `docs/security.md`; performance: `docs/performance.md`
- Testing and evidence: `docs/testing.md`, `docs/test-evidence.md`; known limitations: `docs/known-limitations.md`
