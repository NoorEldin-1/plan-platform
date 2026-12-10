# Architecture

Defaults from spec pp.12-14; decisions recorded in `docs/adr/`.

## Runtime
Modular NestJS monolith (`apps/api`), Next.js web (`apps/web`), and a separate worker (`apps/worker`) in a pnpm + Turborepo monorepo. Each domain owns its state transitions. The worker reuses domain services and permissions.

```
Browser --> Nginx --> apps/web (Next.js) --> apps/api (NestJS, /api/v1)
                                                |-- PostgreSQL 16 (RLS)
                                                |-- Valkey (BullMQ, cache)
                                                |-- S3-compatible storage
                                                '-- Keycloak (OIDC)
apps/worker <-- BullMQ <-- outbox dispatcher <-- outbox_events (PostgreSQL)
```

## Layers
- Web: Next.js, TypeScript, Tailwind, shadcn/ui, TanStack Table, Lucide, dnd-kit, Tiptap, ECharts, React Flow, next-intl.
- API: NestJS REST + OpenAPI, CASL-based scoped authorization, zod validation.
- Data: PostgreSQL + Prisma, RLS with FORCE ROW LEVEL SECURITY, runtime role without BYPASSRLS, `SET LOCAL app.org_id` per transaction.
- Async: transactional outbox -> dispatcher -> BullMQ on Valkey; DB is source of truth for job state; idempotency keys.
- Identity: Keycloak OIDC, membership resolved per request.
- Storage: S3-compatible (SeaweedFS locally), short-lived signed URLs.
- Realtime: Socket.IO with membership check on subscribe and per-event access check.
- Optional: Meilisearch, Temporal, LiteLLM, pgvector, Ollama/vLLM.

## Packages
`database`, `auth`, `permissions`, `ui`, `types`, `validation`, `api-client`, `workflow-engine`, `social-connectors`, `notifications`, `ai-sdk`, `testing` (scope `@plan/*`).

## Database invariants
UUID PKs; `organization_id` on all tenant rows; organization-aware composite FKs; money as decimal + currency; effort as integer minutes; UTC timestamps plus IANA zone where local scheduling matters; uniqueness for membership per org/user, task code per project, dependency pair, one decision per approver and step.

## Conventions
- API errors: `{ error: { code, message, details?, correlationId } }`.
- Ports: web 3000, api 4000, worker health 4100.
- Local substitutes: Mailpit, mock social provider, mock LLM gateway, local Keycloak, local S3.
