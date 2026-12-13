# Deployment

Environments: local, staging, production, each with distinct databases, secrets, identity config, object storage, and external accounts.

## Local
See README quickstart. Infrastructure via `infrastructure/docker-compose.dev.yml`: Postgres, Valkey, Keycloak (realm import), SeaweedFS, Mailpit.

## Staging / production (readiness, task 4.10)
- Docker Compose: web, api, worker, Postgres, Valkey, Keycloak, private object storage, Nginx, monitoring.
- Keep DB, cache, and internal ports off the public network; HTTPS through the approved proxy.
- Runtime DB role `plan_app` (no BYPASSRLS) for the API, `plan_worker` (no BYPASSRLS, `WORKER_DATABASE_URL`) for the worker, migrations under `plan_migrator`. Production must create the three roles out of band before the first migration (see `infrastructure/postgres/init`).
- Configuration areas: app/API URLs and allowed origin, OIDC settings, session secret, DB/cache URLs, worker concurrency, object store, email transport, social OAuth, AI gateway, telemetry, backup destination, alert routes.

## Database migration step
Every deploy runs the migration step under `plan_migrator`, in this order: `prisma migrate deploy`, then the permission catalog sync (`node dist/sync-permissions-cli.js`, both are the `migrate` script of `@plan/database`). The sync inserts any key of the catalog in `@plan/permissions` that the `permissions` table lacks (insert-only and idempotent, it never updates or deletes), so a custom role can hold every catalog permission. It is compiled JavaScript and needs no dev dependencies, but it needs the built `@plan/database` and `@plan/permissions` packages (`turbo run build --filter=@plan/database`), and `prisma migrate deploy` needs the Prisma CLI: run the step from a build/migrator image that has both (task 4.10 must include it, and must run it before the new API and worker start).

## Release procedure
Validate migrations in staging, back up before production changes, deploy compatible versions, run smoke tests. Roll back application images; use a separate recovery plan for irreversible schema changes.

## Operations
Health/readiness probes (`/health`, `/ready`), alerts (errors, queue age, stalled publish jobs, token failures, backup age), correlated logs, backups of DB, object storage metadata, and identity state. RTO/RPO to be agreed (R8). Server and domain are pending (R1).

## File storage and virus scanning (task 2.7)

- Object storage: private bucket (no public ACL). Set `S3_ENDPOINT`, `S3_BUCKET`, credentials and `S3_PUBLIC_ENDPOINT` (the https origin browsers use).
- **Bucket CORS (required):** browsers upload with a presigned PUT directly to the bucket. Allow exactly the web origin(s), methods `PUT, GET, HEAD`, allowed headers `*`, expose `ETag`. Apply with your provider, or `node infrastructure/seaweedfs/configure-cors.mjs https://app.example.com`. Never use `*` as the origin in production.
- ClamAV: a clamd reachable at `CLAMAV_HOST`:`CLAMAV_PORT` with signature updates enabled (freshclam). The worker refuses to start in production without storage and scanner settings; files stay unusable while the scanner is down (fail closed).
- Limits: `UPLOAD_MAX_BYTES` (max 100 MB), `UPLOAD_ALLOWED_MIME_TYPES` (only types whose content can be verified).
