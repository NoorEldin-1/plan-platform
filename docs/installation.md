# Installation and Upgrade

Audience: developers and platform operators. Production packaging is owned by task 4.10; this page covers a clean checkout for development and the upgrade rules that already apply.

## Development install from a clean checkout

Requirements: Node 22 (see `.nvmrc`), pnpm 9.15.0, Docker with Compose.

```
pnpm install --frozen-lockfile
cp .env.example .env      # local-only development secrets
pnpm dev:up               # Postgres (pgvector image), Valkey, Keycloak, SeaweedFS, Mailpit
pnpm db:migrate           # prisma migrate deploy + permission catalog sync (migration role)
pnpm db:seed              # two demo organizations, default roles, synthetic users
pnpm dev                  # web :3000, api :4000, worker health :4100
```

Verify: `GET http://localhost:4000/health` answers 200 and `GET /ready` answers 200 once Postgres and Valkey are reachable. Sign in at `http://localhost:3000` with a seeded user (see the seed output); invitation e-mails appear in Mailpit on `http://localhost:8025`.

Optional compose profiles: `monitoring` (Prometheus, Alertmanager, Grafana), `ollama` (local LLM), and the `mock-llm` double. See `docs/integrations.md`.

Reset everything: `pnpm dev:reset` (drops volumes). A database created before the `plan_worker` role or the pgvector image existed must be reset or upgraded as described below.

Heavy verification (integration, production builds, full browser suite) runs on GitHub Actions only; see `docs/testing.md`.

## Upgrading an existing database to Phase 4

1. Take a backup first (`infrastructure/backup/README.md`; the deploy script also takes one before migrating).
2. Use the `pgvector/pgvector:pg16` image (or install the extension on your server).
3. As a superuser run `CREATE EXTENSION vector;` in the PLAN database. The Phase 4 migration stops with a clear message if the extension is missing.
4. Run the migration step under the migration role: `prisma migrate deploy`, then the permission catalog sync (both are the `migrate` script of `@plan/database`).
5. Restart API and worker. New permission keys (`automation.*`, `ai.*`, settings) are granted to default roles by the catalog sync; custom roles are never changed automatically.
6. Review feature flags for each organization (see `docs/admin-guide.md`).

Upgrade from v0.2.0 to v1.0.0 follows the same steps; migrations are forward-only. Rolling back application images is safe as long as no irreversible migration has run; otherwise use the recovery plan in `docs/runbook.md`.

## Production install and upgrade

Production: see `deployment.md` (Compose stack behind nginx with TLS, environment files, `scripts/deploy/deploy.sh` with its smoke test and automatic rollback, `scripts/deploy/rollback.sh`, and the notes for a shared host behind an edge proxy).
