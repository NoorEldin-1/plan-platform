# Deployment

Environments: local, staging, production, each with distinct databases, secrets, identity config, object storage, and external accounts.

## Local
See README quickstart. Infrastructure via `infrastructure/docker-compose.dev.yml`: Postgres, Valkey, Keycloak (realm import), SeaweedFS, Mailpit.

## Staging / production (task 4.10)

Everything below is ready; activation waits for a server and a domain (readiness R1). It is verified on every change by the CI `prod-like` job on a disposable GitHub runner (never a real server).

- Images: `infrastructure/prod/Dockerfile`, one shared build and four targets: `api`, `worker`, `web` (Next.js standalone) and `migrate` (Prisma CLI + migrations). Runtime images: Node base pinned by tag and digest (every third-party image in the compose files is pinned `tag@sha256:...`; refresh a digest deliberately when upgrading), `NODE_ENV=production`, non-root user `node`, healthcheck, production dependencies only, no mock servers, the web app built without `NEXT_PUBLIC_ENABLE_DEV_TOOLS`. Build: `docker build -f infrastructure/prod/Dockerfile --target api -t <registry>/api:<tag> .` (same for `worker`, `web`, `migrate`; pass `--build-arg PLAN_VERSION=<tag>`).
- Stack: `infrastructure/docker-compose.prod.yml` (web, api, worker, PostgreSQL with pgvector, Valkey with a password, Keycloak on its own database, SeaweedFS S3, ClamAV with freshclam, nginx; profile `monitoring`: Prometheus, Alertmanager, node-exporter, Grafana; profile `backup`: the 4.11 backup runner). Only nginx publishes ports (80 redirects to https, 443, and the Keycloak administration listener on 127.0.0.1 only). `/metrics`, `/ready` (also under `/api/...`) and every internal port stay on the private network. Docker-published ports bypass host firewalls such as ufw: on a shared host set `HTTP_BIND` to a specific address, or use edge mode.
- Hosts (one TLS certificate for all three): `PLAN_DOMAIN` (web, `/api`, `/realtime` websocket), `AUTH_DOMAIN` (Keycloak), `FILES_DOMAIN` (S3 API for presigned uploads; `S3_ENDPOINT` must be https in production). nginx terminates TLS and adds HSTS only; every other security header (CSP, nosniff, frame, referrer, permissions) comes from the apps (4.8a) and is not duplicated. On every request to web and API it sets `x-plan-client-ip` (real client address) and `x-internal-proxy-secret` (`INTERNAL_PROXY_SECRET`), overwriting client-sent copies, and sends exactly one `X-Forwarded-For` hop. Coarse rate limits: `/auth/*`, `/api/v1/webhooks/*`, `/api/*`, the identity host.
- Identity: `infrastructure/keycloak/realm-prod.json`, imported on first start: no demo users, redirect URI exactly `${APP_URL}/auth/callback`, PKCE, TLS required, brute-force protection, password policy, required actions (verify e-mail by default; OTP and password update available). The client secret comes from `OIDC_CLIENT_SECRET`.
- Login theme: the sign-in pages (password, one-time code, forgot and update password, sign-up, verify e-mail, errors, suspended account) use the PLAN theme in `infrastructure/keycloak/themes/plan`, mounted read-only into the Keycloak container by `docker-compose.prod.yml`. `realm-prod.json` sets `loginTheme` only when the realm is first created, so on an existing installation: deploy the files, restart Keycloak once (production mode caches themes at start), open the admin tunnel below and run `node infrastructure/keycloak/login-theme.mjs --url http://localhost:8081 --realm plan` (forgot-password and verify-e-mail need an SMTP server configured in the realm). Production is invitation-only: `realm-prod.json` has `registrationAllowed: false` and the web app hides "Create an account" unless `AUTH_REGISTRATION_ENABLED=true`. To open self-registration later, configure SMTP, run the script with `--registration on` (it refuses while `verifyEmail` is set and there is no SMTP host, unless `--allow-without-smtp`) and set `AUTH_REGISTRATION_ENABLED=true`; `--registration off` and unsetting the variable close it again. "Forgot password?" on the web `/login` is a normal authorization request (`login_hint=plan:reset`, which the theme forwards to Keycloak's reset form), so after the reset the visitor returns through `/auth/callback` signed in. Set `contactOwnerHref` in `theme.properties` to the address the "Contact an owner" button should open.
- Identity administration: the public identity host answers 404 for `/admin` and `/realms/master` (admin console, admin REST API, administrator sign-in). Administration goes through nginx's listener bound to `127.0.0.1:${KEYCLOAK_ADMIN_PORT}` (default 8081) only. From a workstation: `ssh -L 8081:127.0.0.1:8081 <server>`, then open `http://localhost:8081/admin/` (Keycloak's admin hostname is `http://localhost:8081`, so keep the same local port). On the server itself, `curl http://localhost:8081/...` or `docker compose exec keycloak /opt/keycloak/bin/kcadm.sh ...` work too. Create named administrators, then disable the bootstrap one.
- Configuration, two files, both outside the repository (mode 0600), with least privilege for secrets:
  - deployment file: a copy of `.env.production.example` or `.env.staging.example`, pointed to by `PLAN_ENV_FILE`. It holds domains, ports, the proxy mode, resource caps, the database role passwords, the Keycloak admin, the backup key and the monitoring secrets. Only compose interpolation and the deploy scripts read it; **no container loads it**.
  - application file: a copy of `.env.app.example` (one template for both environments), pointed to by `PLAN_APP_ENV_FILE` (environment, or the deployment file). It is the only `env_file` of the api, worker and web containers. `deploy.sh` refuses it if it holds an infrastructure secret (list: `INFRA_ONLY_KEYS` in `scripts/deploy/lib.sh`). Compose injects the database URL of each container's own role (api: `plan_app`, worker: `plan_worker`, web: none).
  - Staging and production never share a database, secret, realm, bucket or backup key. Tests keep the application template complete (every variable the apps read, one place to add a new one) and enforce the split.
- Resource caps: every service has `mem_limit` and `cpus` (overridable `*_MEM` / `*_CPUS` in the deployment file). The defaults fit a shared host with about 4-6 GB free: nginx 128m, api 512m, worker 512m, web 448m, PostgreSQL 768m (`shared_buffers` 128MB), Valkey 256m (`maxmemory` 192mb, `noeviction`, because BullMQ must never lose queue keys: a full Valkey fails writes loudly instead), Keycloak 768m (heap `-Xmx448m`), SeaweedFS 384m, ClamAV 1536m (the signature database needs about 1 GB). Always-on ceiling is about 5.3 GB, and real use is lower. Monitoring adds about 0.8 GB. Node heaps (`--max-old-space-size`) stay below each cap. Raise ClamAV first if it is OOM-killed during signature reloads.
- Database roles: the `db-bootstrap` one-shot (superuser) creates or rotates `plan_migrator`, `plan_app`, `plan_worker`, `keycloak` and `plan_backup` (read-only, `BYPASSRLS`, `pg_read_all_data`, used only by the 4.11 backup job; Valkey is intentionally not backed up), and creates the `pgcrypto`, `citext` and `vector` extensions, on a fresh volume and on an existing database alike.

## Behind an edge proxy (shared host, e.g. OpenLiteSpeed)
Set `PLAN_PROXY_MODE=edge` in the deployment file. `scripts/deploy/lib.sh` then layers `infrastructure/prod/compose.edge.yml`:
- nginx publishes only `127.0.0.1:${EDGE_PORT}` (default 8090, plain HTTP) and the admin listener `127.0.0.1:${KEYCLOAK_ADMIN_PORT}`. It does not use ports 80/443.
- The compose network gets a fixed subnet (`PLAN_NETWORK_SUBNET`, default 172.30.0.0/24). Pick a free one on the host. The edge's connections arrive through Docker's port forwarding from that network's gateway (`EDGE_TRUSTED_PROXY`, default 172.30.0.1). nginx trusts `X-Forwarded-For` from that address only, and only its right-most entry (`real_ip_recursive off`: exactly one hop, the one the edge appended; a visitor-supplied header is ignored). Rate-limit zones, `x-plan-client-ip` and the forwarded `X-Forwarded-For` all use that real visitor address.
- The edge terminates TLS, redirects http to https and sends **HSTS**. nginx sends no HSTS on the plain listener, so the header appears exactly once. In standalone mode nginx sends it.
- `TLS_CERT_DIR` is still required: containers reach the public names (OIDC issuer, S3 endpoint) over https on nginx's internal 443 listener (network aliases), never through the edge. Mount a copy of the edge's certificate for the three names, and renew it together with the edge's.
- `smoke.sh` targets `127.0.0.1:${EDGE_PORT}` (public names pinned with `--connect-to`) and checks that nginx sends no HSTS there.
- Switching modes changes the network: run `docker compose ... down` (without `-v`) first, then `deploy.sh`.

OpenLiteSpeed setup (done by the operator; nothing here touches a server):
1. Create one virtual host per name (`PLAN_DOMAIN`, `AUTH_DOMAIN`, `FILES_DOMAIN`), or one with all three as aliases, with the TLS certificate and "Force HTTPS" or a rewrite to https.
2. Add an External App of type "Web Server": address `127.0.0.1:8090` (`EDGE_PORT`), keep-alive on, max connections around 100, and initial/retry timeouts of 60 s. Use 3600 s for the realtime websocket.
3. Add a Context `/` of type "Proxy" to that External App on each virtual host, for ordinary HTTP.
   Then, on the `PLAN_DOMAIN` virtual host only, add a **WebSocket Proxy** (Virtual Host > WebSocket Proxy): URI `/realtime/`, address `127.0.0.1:8090` (the same `EDGE_PORT`), timeout 3600 s. It carries only the socket. The audit measured the handshake failing behind OpenLiteSpeed with `Connection header value must be Upgrade`; OpenLiteSpeed handles websocket upgrades through a WebSocket Proxy entry, not through a plain proxy context. This was analysed from the repository and the measurement, not tested on the server, so verify it as below. `infrastructure/prod/edge/openlitespeed-vhost.conf.example` has the same setup as configuration text.
   - The socket client uses the websocket transport only (`transports: ['websocket']` in `apps/web/src/lib/notifications/realtime.ts`), so no plain request is made under `/realtime/`.
   - The page's socket ticket is fetched from **`/rt/ticket`**, outside that prefix, and the client uses only that path. `/realtime/ticket` still exists in the web app and nginx, but **behind the WebSocket Proxy entry OpenLiteSpeed answers 404 for it** (an old tab that still asks for it simply runs without live updates until it is reloaded). It works only where no WebSocket Proxy entry covers `/realtime/`.
   - After saving, do a graceful restart and check from any machine: `curl -si -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' 'https://PLAN_DOMAIN/realtime/?EIO=4&transport=websocket'` and expect `HTTP/1.1 101 Switching Protocols`. In the browser the network panel shows the `/realtime/` request with status 101 and the console has no websocket error.
4. Make OpenLiteSpeed pass the original `Host` header (default for proxy contexts) and append the visitor to `X-Forwarded-For` (default). Do not strip it.
5. Add the header `Strict-Transport-Security: max-age=31536000; includeSubDomains` on the virtual hosts.
6. Raise the request body limit on `FILES_DOMAIN` to at least `UPLOAD_PROXY_MAX_BODY`.
7. Never proxy `127.0.0.1:8081` (Keycloak administration) through OpenLiteSpeed.

CI proves edge mode on every change: the prod-like drill puts a throw-away TLS edge in front of the loopback port. It checks HSTS once, OIDC discovery, admin 404, per-visitor sign-in limits (visitor A limited, visitor B not, visitor C claiming to be A in its own `X-Forwarded-For` not), and that nginx logs the visitor addresses.

## Separate services on Dokploy
Every part runs as its own Dokploy service, built from the `main` branch of the GitLab copy of this repository. Work and tests happen on GitHub; a tested commit that reaches GitLab `main` is the deploy.

### Releasing
GitLab `main` is protected: nobody pushes to it, and it takes merge requests only as a fast-forward and only when their pipeline passed. The platform builds `main`, so it never sees a commit without a green gate, and no deploy token exists.
1. Merge the pull request on GitHub and wait until `CI gate` is green on `main` for that commit.
2. `git push gitlab <sha>:refs/heads/release/<name> -o merge_request.create -o merge_request.target=main -o merge_request.merge_when_pipeline_succeeds -o merge_request.remove_source_branch`
3. The pipeline (`.gitlab-ci.yml`) checks that GitHub's gate is green for exactly this commit (`scripts/deploy/verify-github-gate.mjs`), the migration and packaging rules, and secrets. Then GitLab merges by itself, the same commit becomes `main`, and the platform deploys it.
4. Ten minutes later the `smoke` job checks the public names (`scripts/deploy/smoke-public.sh`).


| Service | Source | Notes |
|---|---|---|
| `edge` | `infrastructure/nginx/Dockerfile` | the only service with domains and on the shared proxy network; Traefik terminates TLS |
| `web`, `api`, `worker` | `infrastructure/prod/Dockerfile`, stages of the same name | `SCHEMA_WAIT=true` on api and worker |
| `release` | same Dockerfile, stage `migrate`, command `node release.mjs` | backup, migrations, permission sync |
| `backup` | `infrastructure/backup/Dockerfile`, command `serve.sh` | daily, and on request of `release` |
| `keycloak` | `infrastructure/keycloak/Dockerfile` | realm and theme inside |
| `postgres`, `valkey`, `seaweedfs`, `clamav` | pinned images of `docker-compose.prod.yml` | updates stop the old one first |

- **Network:** the services share a private overlay network, under the names the compose file uses. Only `edge` also joins the proxy's network, so other projects on the host cannot reach the databases or the object store.
- **Order:** nothing orders the builds. `release` asks `backup` for a backup when migrations are pending (shared folder `BACKUP_REQUEST_DIR`), then migrates. A new api or worker starts only once the newest migration of its own build is applied; until then it is not healthy and the previous one serves. When a migration fails or the backup does not succeed, the previous release simply keeps running.
- **Rollback:** a service that never becomes healthy is rolled back by the platform. To go back by hand, push the previous commit to GitLab `main` as a revert.
- **Contract migrations:** set `PLAN_ALLOW_CONTRACT_MIGRATION=true` on `release` for that one deploy.
- **Database roles:** `infrastructure/prod/postgres/bootstrap.sql` runs once by hand, on a new installation or to rotate a password.
- **Backup service:** runs as uid 70 without capabilities. It holds `BACKUP_AGE_RECIPIENT` (a public key) and a read-only object store identity (`S3_CREDENTIALS_FILE`), so neither the service nor the platform's settings can open or delete what it protects. The private key is kept offline, in two places. `BACKUP_REQUIRE_OFFSITE=1` with `BACKUP_OFFSITE_MODE=pull` states that another host fetches the sets (`infrastructure/ops/README.md`). The folder shared with `release` belongs to group 10070, mode 2770.
- **Object store identities:** the platform keeps its own copy of the store's identity file (`s3.json`) and writes it again on every deploy of `seaweedfs`. Add an identity there as well, or the next deploy of that service removes it and the backup fails with 403. Until the platform allows the host path of `S3_CREDENTIALS_FILE` as a mount, the backup service runs with `S3_ACCESS_KEY` and `S3_SECRET_KEY`.
- **Identity administration:** nginx's listener 8081 is not published and answers its own container only, because `edge` shares the proxy's network with other projects. Scripts: `docker exec` into the `keycloak` container (`kcadm.sh`), or into `edge` for a request to `127.0.0.1:8081`. Browser: on the host, `socat TCP-LISTEN:8081,bind=127.0.0.1,fork EXEC:"nsenter -t <pid of the edge container> -n socat STDIO TCP:127.0.0.1:8081"`, then `ssh -L 8081:127.0.0.1:8081 <server>`. Turn brute-force protection on for the `master` realm too.
- **Visitor addresses:** `EDGE_TRUSTED_PROXY` on `edge` is the exact address of the proxy container on the shared network, never the whole network: any project there could otherwise claim to be a visitor. It can change when the proxy is recreated; the host watcher (`infrastructure/ops`) reports it.

## Restore on separate services
For a lost database or host. Needs the offline private key and, when the host is gone, a set from the off-site copy. Practise it monthly (below) before it is needed.
1. Stop `api`, `worker`, `web` and `keycloak` (scale to 0). Leave `postgres` and `seaweedfs` running. On a new host create them empty first, run `infrastructure/prod/postgres/bootstrap.sql`, and create the bucket.
2. Put the set into the backups volume if it is not there (`<name>/` with its `SHA256SUMS`; owner uid 70).
3. Start a one-off container of the backup image on the private network, with the backups volume read-only, the private key on a tmpfs (owner uid 70, mode 400), and for this run only: `RESTORE_DATABASE_URL` and `RESTORE_KEYCLOAK_DATABASE_URL` as the database superuser, and the object store keys of the application, because the backup's own identity cannot write. In it:
   ```sh
   export BACKUP_DESTINATION=/backups BACKUP_ENCRYPTION_KEY_FILE=/run/key/age-identity.txt
   /opt/plan-backup/restore.sh --set <name> --verify-only                  # changes nothing
   /opt/plan-backup/restore.sh --set <name> --components identity --force  # sign-in first
   /opt/plan-backup/restore.sh --set <name> --components db --force
   /opt/plan-backup/restore.sh --set <name> --components objects --force
   ```
   `--force` is only for targets that are not empty. Every step compares row counts or checksums with the set and stops on a difference.
4. Start `keycloak`, then `release` (migrates an older set to head), `api`, `worker`, `web`. Check sign-in, a file download, the audit log and the worker's `/ready`.
5. Remove the one-off container and the copy of the key.

**Monthly drill:** the first Monday of each month, do steps 2 to 5 against scratch databases and a scratch object store on an internal network, from the off-site copy. Write the date, the set name and the duration in `release-evidence.md`. A drill that takes longer than the agreed RTO is a finding.

## Database migration step
Every deploy runs the `migrate` image as `plan_migrator`, before the new API and worker start: `check-migrations.mjs` (refuses a database that has migrations the image does not ship, a failed migration, or a pending contract migration without opt-in), `prisma migrate deploy`, then the permission catalog sync (insert-only, idempotent).

## Migration safety (expand/contract)
Migrations run while the previous release still serves, and an image rollback puts the previous release back on the new schema. So every migration must keep the **previous** release working (expand): add tables, nullable columns or columns with defaults, indexes, new constraints. Removing or renaming something the previous release uses, changing a column type, or making an existing column `NOT NULL` is a **contract** step. Ship it in a later release, once no running release needs the old shape, and mark `migration.sql` with `-- plan:contract <why it is safe now>`.
- Lint (`infrastructure/prod/migrate/migration-safety.mjs`, a packaging test over every shipped migration): `DROP TABLE/COLUMN/TYPE/VIEW/SCHEMA`, `RENAME`, `ALTER COLUMN ... TYPE` and `SET NOT NULL` on a table the migration did not create must carry `-- plan:contract` or `-- plan:expand-safe <reason>` (for a flagged statement that is in fact compatible).
- Deploy gate: `check-migrations.mjs` refuses a pending contract migration unless the operator deploys with `PLAN_ALLOW_CONTRACT_MIGRATION=true`. Set it for that one deploy, after verifying the backup. The opt-in also **disables the automatic image rollback**, and the recovery path is then the pre-deploy backup.
- Role passwords: `db-bootstrap` re-asserts role attributes and passwords on every deploy. A changed password applies before the app containers are recreated: running pools keep working, and new connections of the old containers fail until `up` recreates them moments later. Rotate as part of a deploy.

## Performance indexes: lock timeout, retry, reversal
Migration `20261214000900_performance_indexes` (task 4.9) adds four indexes and one stored generated column, `audit_logs.project_ref`. It starts with `SET lock_timeout = '5s'` and ends with `RESET lock_timeout`.
- **What the timeout does.** Each statement waits at most 5 s for its table lock and then fails, instead of queueing behind a long transaction and blocking every write of the still-serving previous release. It bounds the wait, not the work: once a lock is held, the build or rewrite runs to the end. Adding the generated column rewrites `audit_logs` under an exclusive lock, so on a large table (check `SELECT count(*) FROM audit_logs` first) deploy in a quiet period. The index builds block writes to `tasks`, `task_assignees` and `publishing_jobs` while they run (the repository never uses `CONCURRENTLY`; it cannot run inside Prisma's multi-statement migration).
- **If the timeout fires.** The deploy stops at the migration step with the running release untouched. The script runs as one multi-statement query, so nothing is half-applied, and every object is `IF NOT EXISTS` in any case. Prisma still records the migration as started, so `check-migrations.mjs` refuses the next deploy with "unfinished migration". Retry: mark it rolled back (`docker compose ... run --rm migrate npx prisma migrate resolve --rolled-back 20261214000900_performance_indexes`), pick a quieter moment, and run `deploy.sh` again.
- **Manual reversal** (never automatic; the previous release works with or without these objects, so an image rollback needs none of it). Roll the images back first, because the new release reads `audit_logs.project_ref`. Then as `plan_migrator`:
  ```sql
  DROP INDEX IF EXISTS audit_logs_project_ref_idx, tasks_subtask_counts_idx, task_assignees_task_idx, publishing_jobs_org_updated_idx;
  ALTER TABLE audit_logs DROP COLUMN IF EXISTS project_ref;
  DELETE FROM _prisma_migrations WHERE migration_name = '20261214000900_performance_indexes';
  ```
  Reversing the migration while the new images still run breaks the activity feed.

## Release 1.2.0: new application secret
`PROFILE_SECRET_KEYS` (application file) seals project test-account secrets: `id:base64-32-bytes`, generate with `openssl rand -base64 32`. Add it before deploying 1.2.0: the API refuses to start in production without it. Keep it with the other keyrings (losing it makes stored test-account secrets unreadable); rotation: `security.md`.

## Release procedure
`PLAN_ENV_FILE=/etc/plan/.env.production PLAN_APP_ENV_FILE=/etc/plan/app.env scripts/deploy/deploy.sh <tag>`:
1. validates both env files (no placeholders, development values, test doubles, or infrastructure secrets in the application file) and the compose file, and pulls the images if needed;
2. starts PostgreSQL, Valkey and the object store, then takes the mandatory **pre-deploy backup** (`backup` service, task 4.11) when a previous deployment exists;
3. runs `db-bootstrap`, `migrate` (with the contract-migration gate) and the bucket initialisation. A failure here leaves the running release untouched;
4. starts the whole stack and waits for every healthcheck;
5. runs `scripts/deploy/smoke.sh`: https redirect, health, login page, API reachable, OIDC discovery issuer, object store, HSTS exactly once, `/metrics`, `/ready` and identity administration denied, websocket upgrade, API and worker readiness, only nginx publishing ports, admin port on loopback. Only after the smoke tests pass are the tags recorded (current becomes previous, which is the rollback target);
6. if the health wait **or** the smoke tests fail, it rolls the images back to the previous good tag automatically and leaves the recorded tags untouched. `PLAN_AUTO_ROLLBACK=false` or a contract-migration opt-in disables this, and the script then prints the rollback command.

`scripts/deploy/rollback.sh [<tag>]` puts api, worker and web back on the previous (or given) image tag and re-runs the smoke tests. It never touches the schema: migrations are expand/contract, so the previous image works on the new schema. A release with an irreversible schema change is recovered from the pre-deploy backup (`infrastructure/backup/restore.sh`, task 4.11), never by an image rollback.

## Operations
Health/readiness probes (`/health`, `/ready`), alerts (errors, queue age, stalled publish jobs, token failures, backup age), correlated logs, backups of DB, object storage metadata, and identity state. RTO/RPO to be agreed (R8). Server and domain are pending (R1).

## File storage and virus scanning (task 2.7)

- Object storage: private bucket (no public ACL). Set `S3_ENDPOINT`, `S3_BUCKET`, credentials and `S3_PUBLIC_ENDPOINT` (the https origin browsers use).
- **Bucket CORS (required):** browsers upload with a presigned PUT directly to the bucket. Allow exactly the web origin(s), methods `PUT, GET, HEAD`, allowed headers `*`, expose `ETag`. Apply with your provider, or `node infrastructure/seaweedfs/configure-cors.mjs https://app.example.com`. Never use `*` as the origin in production.
- ClamAV: a clamd reachable at `CLAMAV_HOST`:`CLAMAV_PORT` with signature updates enabled (freshclam). The worker refuses to start in production without storage and scanner settings; files stay unusable while the scanner is down (fail closed).

### ClamAV outages

- Healthcheck: the `clamav` service is healthy only when clamd itself answers `PING` (`clamdscan --ping`), not when freshclam or the container's init merely runs.
- The worker does not wait for ClamAV (`depends_on: condition: service_started`), and its `/ready` reports `virus-scanner` but stays 200 while it fails (the check is marked `optional`). Every other job keeps running.
- An upload scanned while clamd is down stays "scan pending" (`uploaded`): it is never served as clean. Its scan is retried with backoff for at least 20 attempts (with the default backoff, well over an hour) instead of the usual `JOB_MAX_ATTEMPTS`; only then is the event dead-lettered, and the file stays unusable.
- `deploy.sh` and `rollback.sh` check ClamAV before starting the stack: an unhealthy clamav container is restarted and waited for, up to `PLAN_CLAMAV_WAIT` seconds (default 300). This is logged and never fatal by itself; a clamd that never recovers still fails the `up --wait` of a deploy.
- Limits: `UPLOAD_MAX_BYTES` (max 100 MB), `UPLOAD_ALLOWED_MIME_TYPES` (empty = every type whose content can be verified; a list narrows it).
