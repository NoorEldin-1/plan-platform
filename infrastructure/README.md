# PLAN local infrastructure

Docker Compose stack for local development (compose project name `plan`).
All credentials here are DEV-ONLY. Host ports bind to `127.0.0.1`.

## Commands (from repo root)

- `pnpm dev:up` - start everything and wait for healthchecks (`up -d --wait`).
- `pnpm dev:down` - stop containers, keep data volumes.
- `pnpm dev:reset` - stop, delete all volumes (fresh DB/realm/bucket), start again.
- `pnpm db:migrate` / `pnpm db:seed` - delegate to `@plan/database` (`db:migrate` builds it first, runs the migrations, then syncs the permission catalog).
- `pnpm check:infra` - clean-start check: brings the stack up, waits for health, then verifies Postgres roles, Keycloak realm, Mailpit and S3. Exits non-zero on failure.

Start sequence for a new checkout: `cp .env.example .env`, `pnpm install`, `pnpm dev:up`, `pnpm db:migrate`, `pnpm db:seed`, `pnpm dev`.

## Services

- postgres (`pgvector/pgvector:0.8.7-pg16`: PostgreSQL 16 with the pgvector extension) on 5432. Database `plan`. Init SQL in `postgres/init/` runs only on first start of the volume.
  - `plan_migrator` / `plan_migrator_dev`: owns the database and `public` schema, creates objects (use for `DATABASE_MIGRATION_URL`).
  - `plan_app` / `plan_app_dev`: runtime role, `NOBYPASSRLS`, not an owner, cannot create. Gets DML on tables created by `plan_migrator` through default privileges (`DATABASE_URL`).
  - `plan_worker` / `plan_worker_dev`: the background worker's role (`WORKER_DATABASE_URL`), same attributes as `plan_app`, but the only role allowed to call `plan_outbox_claim()` and holding DML on `outbox_events` (select, update) and `idempotency_keys` only. An existing dev volume created before this role existed needs `pnpm dev:reset` (the role is created by the bootstrap SQL, which runs only on a fresh volume).
  - Bootstrap superuser `postgres` / `postgres_dev` (admin only; never used by the app).
- valkey (`valkey/valkey:8`) on 6379.
- keycloak (`quay.io/keycloak/keycloak:26.0`, `start-dev --import-realm`) on 8080. Admin console login `admin` / `admin`.
- seaweedfs S3 API on 8333; `seaweedfs-init` creates the bucket `plan-dev` and exits. Access key `plan-dev-access-key`, secret `plan-dev-secret-key` (see `seaweedfs/s3.json`).
- mailpit: SMTP 1025 (accepts any auth), web UI http://localhost:8025.

## Keycloak login theme `plan`

`keycloak/themes/plan` is mounted into the dev Keycloak, which runs `start-dev` (no theme cache: edit a template or the stylesheet and reload). It reproduces the `/login` design for every Keycloak page, in English and Arabic (RTL), light and dark. `realm-plan.json` selects it (`loginTheme`) and enables self-registration and the English/Arabic locales (the web app shows the sign-up link because the dev `.env.example` sets `AUTH_REGISTRATION_ENABLED=true`; `realm-prod.json` keeps registration off, switch it with `login-theme.mjs --registration on|off`); on an existing dev realm run `node infrastructure/keycloak/login-theme.mjs` once (or `pnpm dev:reset`).

## Keycloak realm `plan`

Imported from `keycloak/realm-plan.json` on first start (the import is skipped if the realm already exists; use `pnpm dev:reset` after editing the file).

- Client `plan-web`: confidential, secret `plan-web-dev-secret`, authorization code flow with PKCE (S256), redirect `http://localhost:3000/*` (the app uses `/auth/callback`; post-logout returns to `/login`). An audience mapper on the client itself adds `aud: plan-api` to access tokens. The realm defines no `clientScopes` on purpose: that key replaces Keycloak's built-in scopes (`basic` carries `sub`), so default scopes are referenced by name only.
- Client `plan-api`: bearer-only, target audience for token verification.
- Demo users (password `Passw0rd!`): `ownerA@orga.test`, `memberA@orga.test`, `clientA@orga.test` (a client-portal e2e identity, provisioned by that spec), `ownerB@orgb.test`. They exist only as identities; org membership comes from the PLAN database seed.
  Their Keycloak ids are fixed UUIDs (see `realm-plan.json`) so `sub` is stable across resets. The PLAN database seed links them by verified email on first sign-in (ADR-004).
- Issuer: `http://localhost:8080/realms/plan`.

## Port conflicts

Override host ports through the shell environment or `infrastructure/.env` (compose reads that file), for example `VALKEY_PORT=6380 pnpm dev:up`. `pnpm check:infra` honours the same variables (`POSTGRES_PORT`, `VALKEY_PORT`, `KEYCLOAK_PORT`, `S3_PORT`, `MAILPIT_UI_PORT`, `SMTP_PORT`). Remember to update the matching URLs in your `.env`.

## Troubleshooting

- Keycloak takes 30-60 s on first start; `dev:up` waits for it.
- Editing `realm-plan.json`? The import is skipped when the realm exists: `pnpm dev:reset`, then `pnpm db:migrate && pnpm db:seed`.
- Changed `postgres/init/*.sql`? They only run on an empty volume: `pnpm dev:reset`.
- Logs: `docker compose -f infrastructure/docker-compose.dev.yml logs -f <service>`.

## Files: ClamAV and bucket CORS (task 2.7)

- `clamav` (clamd on `127.0.0.1:${CLAMAV_PORT:-3310}`) scans every upload before it can be used. It needs roughly
  1.2 GB of RAM to hold the signature database and takes 1-3 minutes to answer `PING` after a cold start; the image
  ships a database, so dev runs with `CLAMAV_NO_FRESHCLAMD=true` (production must run freshclam). Do not run it
  next to other heavy stacks on a small Docker VM.
- Browsers upload with a presigned PUT straight to the object store, from the web origin, so the bucket needs a CORS
  rule for that origin. Locally: `node infrastructure/seaweedfs/configure-cors.mjs http://localhost:3000` after
  `pnpm dev:up` (needs `pnpm --filter @plan/storage build`).
  Production: apply the same rule once per bucket with the exact web origin, methods `PUT, GET, HEAD`, allowed
  headers `*` (the signed `content-type`), never a wildcard origin. Set `S3_PUBLIC_ENDPOINT` when browsers reach the
  store under another hostname than the API does.
