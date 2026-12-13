# Deployment

Environments: local, staging, production, each with distinct databases, secrets, identity config, object storage, and external accounts.

## Local
See README quickstart. Infrastructure via `infrastructure/docker-compose.dev.yml`: Postgres, Valkey, Keycloak (realm import), SeaweedFS, Mailpit.

## Staging / production (task 4.10)

Everything below is ready; activation waits for a server and a domain (readiness R1). It is verified on every change by the CI `prod-like` job on a disposable GitHub runner (never a real server).

- Images: `infrastructure/prod/Dockerfile`, one shared build and four targets: `api`, `worker`, `web` (Next.js standalone) and `migrate` (Prisma CLI + migrations). Runtime images: pinned Node base, `NODE_ENV=production`, non-root user `node`, healthcheck, production dependencies only, no mock servers, the web app built without `NEXT_PUBLIC_ENABLE_DEV_TOOLS`. Build: `docker build -f infrastructure/prod/Dockerfile --target api -t <registry>/api:<tag> .` (same for `worker`, `web`, `migrate`; pass `--build-arg PLAN_VERSION=<tag>`).
- Stack: `infrastructure/docker-compose.prod.yml` (web, api, worker, PostgreSQL with pgvector, Valkey with a password, Keycloak on its own database, SeaweedFS S3, ClamAV with freshclam, nginx; profile `monitoring`: Prometheus, Alertmanager, node-exporter, Grafana; profile `backup`: the 4.11 backup runner). Only nginx publishes ports (80 redirects to https, 443). `/metrics`, `/ready` and every internal port stay on the private network.
- Hosts (one TLS certificate for all three): `PLAN_DOMAIN` (web, `/api`, `/realtime` websocket), `AUTH_DOMAIN` (Keycloak), `FILES_DOMAIN` (S3 API for presigned uploads; `S3_ENDPOINT` must be https in production). nginx terminates TLS and adds HSTS only; every other security header (CSP, nosniff, frame, referrer, permissions) comes from the apps (4.8a) and is not duplicated. On every request to web and API it sets `x-plan-client-ip` (real client address) and `x-internal-proxy-secret` (`INTERNAL_PROXY_SECRET`), overwriting client-sent copies, and sends exactly one `X-Forwarded-For` hop. Coarse rate limits: `/auth/*`, `/api/v1/webhooks/*`, `/api/*`, the identity host.
- Identity: `infrastructure/keycloak/realm-prod.json`, imported on first start: no demo users, redirect URI exactly `${APP_URL}/auth/callback`, PKCE, TLS required, brute-force protection, password policy, required actions (verify e-mail by default; OTP and password update available). The client secret comes from `OIDC_CLIENT_SECRET`.
- Configuration: copy `.env.production.example` or `.env.staging.example` outside the repository, fill every `<...>`, set `PLAN_ENV_FILE`. Staging and production never share a database, secret, realm, bucket or backup key. A test keeps both templates complete (every variable the apps read).
- Database roles: the `db-bootstrap` one-shot (superuser) creates or rotates `plan_migrator`, `plan_app`, `plan_worker`, `keycloak` and `plan_backup` (read-only, `BYPASSRLS`, `pg_read_all_data`, used only by the 4.11 backup job; Valkey is intentionally not backed up), and creates the `pgcrypto`, `citext` and `vector` extensions, on a fresh volume and on an existing database alike.

## Database migration step
Every deploy runs the `migrate` image as `plan_migrator`, before the new API and worker start: `check-migrations.mjs` (refuses a database that has migrations the image does not ship, or a failed migration), `prisma migrate deploy`, then the permission catalog sync (insert-only, idempotent).

## Release procedure
`PLAN_ENV_FILE=/etc/plan/.env.production scripts/deploy/deploy.sh <tag>`:
1. validates the env file (no placeholders, development values or test doubles) and the compose file, pulls the images if needed;
2. starts PostgreSQL, Valkey and the object store, then takes the **pre-deploy backup** (`backup` service, task 4.11) when a previous deployment exists;
3. runs `db-bootstrap`, `migrate` and the bucket initialisation;
4. starts the whole stack and waits for every healthcheck;
5. records the tags and runs `scripts/deploy/smoke.sh` (https redirect, health, login page, API reachable, OIDC discovery issuer, object store, security headers, `/metrics` and internal endpoints denied, websocket upgrade, API and worker readiness, only nginx publishing ports);
6. on a smoke failure rolls the images back to the previous tag automatically (`PLAN_AUTO_ROLLBACK=false` disables it).

`scripts/deploy/rollback.sh [<tag>]` puts api, worker and web back on the previous (or given) image tag and re-runs the smoke tests. It never touches the schema: migrations are expand/contract, so the previous image works on the new schema. A release with an irreversible schema change is recovered from the pre-deploy backup (`infrastructure/backup/restore.sh`, task 4.11), never by an image rollback.

## Operations
Health/readiness probes (`/health`, `/ready`), alerts (errors, queue age, stalled publish jobs, token failures, backup age), correlated logs, backups of DB, object storage metadata, and identity state. RTO/RPO to be agreed (R8). Server and domain are pending (R1).

## File storage and virus scanning (task 2.7)

- Object storage: private bucket (no public ACL). Set `S3_ENDPOINT`, `S3_BUCKET`, credentials and `S3_PUBLIC_ENDPOINT` (the https origin browsers use).
- **Bucket CORS (required):** browsers upload with a presigned PUT directly to the bucket. Allow exactly the web origin(s), methods `PUT, GET, HEAD`, allowed headers `*`, expose `ETag`. Apply with your provider, or `node infrastructure/seaweedfs/configure-cors.mjs https://app.example.com`. Never use `*` as the origin in production.
- ClamAV: a clamd reachable at `CLAMAV_HOST`:`CLAMAV_PORT` with signature updates enabled (freshclam). The worker refuses to start in production without storage and scanner settings; files stay unusable while the scanner is down (fail closed).
- Limits: `UPLOAD_MAX_BYTES` (max 100 MB), `UPLOAD_ALLOWED_MIME_TYPES` (only types whose content can be verified).
