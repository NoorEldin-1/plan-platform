# ADR-001: Stack choices

Status: Accepted. Date: 2026-12-10.

## Context
The spec (pp.12-14) proposes a modular monolith with a separate worker, in a monorepo.

## Decision
- Monorepo: pnpm workspaces + Turborepo; Node 22, pnpm 9.15.0; TypeScript strict; scope `@plan/*`.
- Web: Next.js, Tailwind, shadcn/ui, next-intl (EN/AR, RTL).
- API: NestJS REST + OpenAPI under `/api/v1`; zod validation; CASL-based permissions.
- Data: PostgreSQL 16 with Prisma; Valkey with BullMQ; S3-compatible storage (SeaweedFS locally); Socket.IO.
- Testing: Vitest, Playwright, Testcontainers.
- Ops: Docker Compose, Nginx, GitHub Actions, OpenTelemetry, Prometheus, Grafana.

## Consequences
One language across stack, shared types and validation. A modular monolith keeps one source of truth for rules; a separate worker isolates background load. Valkey/BullMQ and SeaweedFS compatibility must be verified by tests; storage is swappable for any S3 provider.
