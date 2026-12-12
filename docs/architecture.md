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

## Notifications and realtime
- A feature calls `NotificationsService.notify(tx, ctx, input)` inside its own transaction. That writes one `notification.requested` outbox event carrying the resolved recipients (active members only, with email and locale).
- The worker handler, per recipient and under that recipient's tenant context: applies preferences, inserts the in-app notification (unique on organization, recipient, dedup key), publishes `notification.created` on Valkey (`plan:realtime`), then sends the email.
- Email idempotency: the `notification_deliveries` row (unique on organization, recipient, dedup key, channel) is the claim. It is written as `pending` before the send, so two workers never send the same email. A `failed` row is re-claimed by the retry; a `pending` row whose worker died is re-claimed after 5 minutes.
- Send-then-crash guard: SMTP cannot be exactly-once, so if a worker dies after the relay accepted a message but before the row says `sent`, the re-claimed attempt resends. To make that repeat recognisable, each (organization, recipient, dedup key) has one deterministic `Message-ID` (`<notification.<sha256>@plan.local>`). It is stored in `notification_deliveries.message_id` as part of the claim, before sending, and every retry sends the same value. Relays and mail clients that deduplicate on Message-ID drop the repeat; others show at most one extra copy in this narrow window.
- SMTP 5xx replies are permanent (recorded `failed`, not retried); anything else is transient (the event is retried with backoff, and a `failed` delivery row stays visible to organization admins when retries run out).
- Realtime: Socket.IO at `/realtime`, handshake `auth: { token, orgId }` verified with the same OIDC verifier and membership check as the REST API. A socket belongs to exactly one organization; clients never name rooms, and resource subscriptions go through the deny-by-default `ResourceAuthorizers` registry.
