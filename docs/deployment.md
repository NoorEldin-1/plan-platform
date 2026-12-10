# Deployment

Environments: local, staging, production, each with distinct databases, secrets, identity config, object storage, and external accounts.

## Local
See README quickstart. Infrastructure via `infrastructure/docker-compose.dev.yml`: Postgres, Valkey, Keycloak (realm import), SeaweedFS, Mailpit.

## Staging / production (readiness, task 4.10)
- Docker Compose: web, api, worker, Postgres, Valkey, Keycloak, private object storage, Nginx, monitoring.
- Keep DB, cache, and internal ports off the public network; HTTPS through the approved proxy.
- Runtime DB role `plan_app` (no BYPASSRLS) for the API, `plan_worker` (no BYPASSRLS, `WORKER_DATABASE_URL`) for the worker, migrations under `plan_migrator`. Production must create the three roles out of band before the first migration (see `infrastructure/postgres/init`).
- Configuration areas: app/API URLs and allowed origin, OIDC settings, session secret, DB/cache URLs, worker concurrency, object store, email transport, social OAuth, AI gateway, telemetry, backup destination, alert routes.

## Release procedure
Validate migrations in staging, back up before production changes, deploy compatible versions, run smoke tests. Roll back application images; use a separate recovery plan for irreversible schema changes.

## Operations
Health/readiness probes (`/health`, `/ready`), alerts (errors, queue age, stalled publish jobs, token failures, backup age), correlated logs, backups of DB, object storage metadata, and identity state. RTO/RPO to be agreed (R8). Server and domain are pending (R1).
