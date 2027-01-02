#!/usr/bin/env bash
# CI `prod-like` drill (task 4.10). Runs ONLY on a disposable GitHub-hosted runner (never a real server, never the
# owner's VPS): the production compose stack from a clean checkout, behind nginx with a self-signed CA.
#
#   1. throw-away CA + certificate (plan.test, auth.plan.test, files.plan.test, mailpit), /etc/hosts entries
#   2. env files = .env.production.example (deployment) and .env.app.example (application) with every placeholder
#      replaced (the templates are the source of truth)
#   3. images built twice from infrastructure/prod/Dockerfile: ci-a and ci-b (same code, different version label)
#   4. image checks: non-root user, no devDependencies, no test doubles, no dev tools in the web bundle
#   5. deploy ci-a on an EMPTY database (bootstrap + pgvector + every migration as plan_migrator), smoke.sh
#   6. ports: nothing but nginx answers on the host
#   7. Playwright subset through nginx (prod-like + prod-no-devtools projects), real browser TLS validation
#   8. deploy ci-b (upgrade path on the existing database, real pre-deploy backup), then rollback.sh -> ci-a,
#      verified by image labels; a release whose health wait fails is rolled back automatically, tags untouched
#   9. edge mode: nginx on a loopback port behind a dummy edge proxy (TLS + X-Forwarded-For, like OpenLiteSpeed):
#      smoke over the loopback port, HSTS once, per-visitor sign-in rate limits, spoofed X-Forwarded-For ignored
#  10. separate services (Dokploy): a new API waits for its migration; the release service asks the backup service for
#      a backup, migrates, and only then does the API serve; the nginx and Keycloak images carry their configuration
#
# Usage: infrastructure/prod/ci/prod-like.sh [--keep]
set -euo pipefail
ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
OUT="$ROOT/infrastructure/prod/ci/out"
KEEP=${1:-}
cd "$ROOT"

DOMAIN=plan.test
AUTH_DOMAIN=auth.plan.test
FILES_DOMAIN=files.plan.test
REG=plan-ci
export PLAN_ENV_FILE="$OUT/env.production"
export PLAN_APP_ENV_FILE="$OUT/app.env"
export PLAN_COMPOSE_OVERRIDE="$ROOT/infrastructure/prod/ci/compose.ci.yml"
export PLAN_STATE_DIR="$OUT/state"
export COMPOSE_PROJECT_NAME=plan-prodlike
export SMOKE_CA_FILE="$OUT/ca/ca.crt"
# log, die, compose, validate_env_file, ...
# shellcheck source=scripts/deploy/lib.sh
. "$ROOT/scripts/deploy/lib.sh"

teardown() {
  local code=$?
  if [ "$code" != 0 ]; then
    log "collecting logs"
    for c in split-api split-release split-backup split-nginx; do
      if docker inspect "$c" >/dev/null 2>&1; then docker logs "$c" >"$OUT/$c.txt" 2>&1 && tail -n 30 "$OUT/$c.txt"; fi
    done
    compose ps -a >"$OUT/compose-ps.txt" 2>&1 || true
    compose logs --no-color --timestamps >"$OUT/compose-logs.txt" 2>&1 || true
    if docker inspect plan-ci-edge >/dev/null 2>&1; then
      log "throw-away edge proxy: $(docker inspect -f '{{.State.Status}} (exit {{.State.ExitCode}})' plan-ci-edge)"
      docker logs plan-ci-edge 2>&1 | tail -n 30 || true
      sudo ss -ltnp 'sport = :443' || true
    fi
  fi
  docker rm -f plan-ci-edge split-api split-release split-backup split-nginx >/dev/null 2>&1 || true
  if [ "$KEEP" != --keep ]; then compose --profile monitoring down -v --remove-orphans >/dev/null 2>&1 || true; fi
  exit "$code"
}

rm -rf "$OUT"
mkdir -p "$OUT/ca" "$OUT/tls" "$OUT/secrets" "$PLAN_STATE_DIR"

# --- 1. TLS -----------------------------------------------------------------------------------------------------------
log "throw-away CA and certificate"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=PLAN CI throw-away CA' \
  -keyout "$OUT/ca/ca.key" -out "$OUT/ca/ca.crt" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=$DOMAIN" -keyout "$OUT/tls/privkey.pem" -out "$OUT/tls/req.csr" 2>/dev/null
printf 'subjectAltName=DNS:%s,DNS:%s,DNS:%s,DNS:mailpit\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' \
  "$DOMAIN" "$AUTH_DOMAIN" "$FILES_DOMAIN" >"$OUT/tls/ext.cnf"
openssl x509 -req -in "$OUT/tls/req.csr" -CA "$OUT/ca/ca.crt" -CAkey "$OUT/ca/ca.key" -CAcreateserial -days 2 \
  -extfile "$OUT/tls/ext.cnf" -out "$OUT/tls/cert.pem" 2>/dev/null
cat "$OUT/tls/cert.pem" "$OUT/ca/ca.crt" >"$OUT/tls/fullchain.pem"
chmod 644 "$OUT/tls/privkey.pem" # read by the nginx and mailpit containers; a throw-away key
if ! grep -q " $DOMAIN " /etc/hosts; then
  echo "127.0.0.1 $DOMAIN $AUTH_DOMAIN $FILES_DOMAIN " | sudo tee -a /etc/hosts >/dev/null
fi

# --- 2. Env file from the production template ----------------------------------------------------------------------
log "env file from .env.production.example"
secret() { openssl rand -hex 32; }
S3_ACCESS=$(openssl rand -hex 16)
S3_SECRET=$(secret)
METRICS_TOKEN=$(secret)
KC_ADMIN_PASSWORD=$(openssl rand -hex 24)
printf '%s' "$METRICS_TOKEN" >"$OUT/secrets/metrics_token"
openssl rand -hex 32 >"$OUT/secrets/backup_key"
cp infrastructure/prod/monitoring/alertmanager.example.yml "$OUT/secrets/alertmanager.yml"
cat >"$OUT/secrets/s3.json" <<JSON
{"identities":[{"name":"plan","credentials":[{"accessKey":"$S3_ACCESS","secretKey":"$S3_SECRET"}],"actions":["Admin","Read","List","Tagging","Write"]}]}
JSON
chmod 644 "$OUT/secrets/"*
chmod 600 "$OUT/secrets/backup_key" # backup.sh refuses a key readable by others
sudo chown 70 "$OUT/secrets/backup_key" # the user of the backup image
OIDC_SECRET=$(secret)
cat >"$OUT/infra-overrides.env" <<ENV
PLAN_APP_ENV_FILE=$PLAN_APP_ENV_FILE
PLAN_IMAGE_REGISTRY=$REG
PLAN_IMAGE_TAG=ci-a
PLAN_DOMAIN=$DOMAIN
AUTH_DOMAIN=$AUTH_DOMAIN
FILES_DOMAIN=$FILES_DOMAIN
TLS_CERT_DIR=$OUT/tls
HTTP_BIND=127.0.0.1
PLAN_STATE_DIR=$PLAN_STATE_DIR
KEYCLOAK_ADMIN_USER=ci-admin
KEYCLOAK_ADMIN_PASSWORD=$KC_ADMIN_PASSWORD
POSTGRES_SUPERUSER_PASSWORD=$(secret)
PLAN_MIGRATOR_PASSWORD=$(secret)
PLAN_APP_PASSWORD=$(secret)
PLAN_WORKER_PASSWORD=$(secret)
KEYCLOAK_DB_PASSWORD=$(secret)
VALKEY_PASSWORD=$(secret)
PLAN_BACKUP_DB_PASSWORD=$(secret)
S3_CONFIG_FILE=$OUT/secrets/s3.json
METRICS_TOKEN_FILE=$OUT/secrets/metrics_token
GRAFANA_ADMIN_PASSWORD=$(secret)
ALERTMANAGER_CONFIG_FILE=$OUT/secrets/alertmanager.yml
BACKUP_ENCRYPTION_KEY_HOST_FILE=$OUT/secrets/backup_key
BACKUP_OFFSITE_MODE=pull
ENV
cat >"$OUT/app-overrides.env" <<ENV
APP_URL=https://$DOMAIN
ALLOWED_ORIGINS=https://$DOMAIN
REALTIME_URL=https://$DOMAIN
OIDC_ISSUER=https://$AUTH_DOMAIN/realms/plan
OIDC_CLIENT_SECRET=$OIDC_SECRET
OIDC_REDIRECT_URI=https://$DOMAIN/auth/callback
OIDC_POST_LOGOUT_REDIRECT_URI=https://$DOMAIN/login
SESSION_SECRET=$(secret)
INVITATION_SEAL_KEY=$(secret)
INTERNAL_PROXY_SECRET=$(secret)
S3_ENDPOINT=https://$FILES_DOMAIN
S3_PUBLIC_ENDPOINT=https://$FILES_DOMAIN
S3_ACCESS_KEY=$S3_ACCESS
S3_SECRET_KEY=$S3_SECRET
SOCIAL_TOKEN_ENCRYPTION_KEYS=ci1:$(openssl rand -base64 32)
AUTOMATION_SECRET_KEYS=ci1:$(openssl rand -base64 32)
PROFILE_SECRET_KEYS=ci1:$(openssl rand -base64 32)
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_USER=ci
SMTP_PASSWORD=$(secret)
EMAIL_FROM="PLAN CI <no-reply@plan.test>"
METRICS_TOKEN=$METRICS_TOKEN
ENV
fill() { # template overrides output
  local keys
  keys=$(cut -d= -f1 "$2" | paste -sd'|')
  grep -vE "^(${keys})=" "$1" >"$3"
  cat "$2" >>"$3"
}
fill .env.production.example "$OUT/infra-overrides.env" "$PLAN_ENV_FILE"
fill .env.app.example "$OUT/app-overrides.env" "$PLAN_APP_ENV_FILE"
unset PLAN_APP_ENV_FILE # read from the deployment file, as on a server
validate_env_file

# --- 3. Images ------------------------------------------------------------------------------------------------------
build() {
  local tag=$1 target
  for target in api worker web migrate; do
    log "build $REG/$target:$tag"
    docker build -f infrastructure/prod/Dockerfile --target "$target" --build-arg "PLAN_VERSION=$tag" \
      -t "$REG/$target:$tag" . >"$OUT/build-$target-$tag.log" 2>&1 ||
      {
        tail -n 80 "$OUT/build-$target-$tag.log"
        die "image build failed: $target"
      }
  done
}
build ci-a
build ci-b
trap teardown EXIT

# --- 4. Image checks ------------------------------------------------------------------------------------------------
log "image checks"
for target in api worker web migrate; do
  user=$(docker image inspect --format '{{.Config.User}}' "$REG/$target:ci-a")
  [ "$user" = node ] || die "$target runs as '$user', expected the non-root user node"
done
for target in api worker; do
  docker run --rm --entrypoint sh "$REG/$target:ci-a" -c '
    set -e
    for p in typescript vitest @nestjs/cli @plan/testing testcontainers tsx prisma @swc/core; do
      # Direct links only: a package can legitimately be a transitive (peer) dependency of a runtime package.
      if [ -e "node_modules/$p" ]; then
        echo "dev dependency present: $p" >&2; exit 1
      fi
    done
    if find / -xdev -path "*/mock-server/main.*" 2>/dev/null | grep -q .; then echo "mock server present" >&2; exit 1; fi
    if find node_modules -path "*social-connectors/dist/mock-server*" 2>/dev/null | grep -q .; then
      echo "social mock provider present" >&2; exit 1
    fi
    command -v npm >/dev/null 2>&1 && { echo "npm present in runtime image" >&2; exit 1; }
    test "$NODE_ENV" = production
  ' || die "$target image contains development or test-only material"
done
# The web image is the standalone server only: no dev server, no TypeScript, no test runner. (Dev tools being compiled
# out is proven in the browser by the prod-no-devtools project in step 7.)
docker run --rm --entrypoint sh "$REG/web:ci-a" -c '
  set -e
  test "$NODE_ENV" = production
  test -f /app/apps/web/server.js
  for p in typescript vitest @playwright/test; do
    if [ -e "/app/node_modules/$p" ]; then echo "dev dependency present: $p" >&2; exit 1; fi
  done
' || die "web image contains development material"

# The web container must EXIT (non-zero) when its production trust settings are missing, not log and serve.
web_must_exit() {
  local missing=$1 code
  shift
  set +e
  timeout 60 docker run --rm -e NODE_ENV=production "$@" "$REG/web:ci-a" >"$OUT/web-missing-$missing.log" 2>&1
  code=$?
  set -e
  if [ "$code" = 0 ] || [ "$code" = 124 ]; then die "web did not exit non-zero without $missing (code $code)"; fi
  log "web exits $code without $missing"
}
web_must_exit INTERNAL_PROXY_SECRET -e TRUSTED_PROXY_HOPS=1
web_must_exit TRUSTED_PROXY_HOPS -e "INTERNAL_PROXY_SECRET=$(openssl rand -hex 32)"

# --- 5. Fresh deployment -----------------------------------------------------------------------------------------------
log "deploy ci-a on an empty database"
scripts/deploy/deploy.sh ci-a
vector=$(compose exec -T postgres psql -U postgres -d plan -tAc "SELECT extname FROM pg_extension WHERE extname = 'vector'")
[ "$vector" = vector ] || die "pgvector extension missing after bootstrap"
applied=$(compose exec -T postgres psql -U postgres -d plan -tAc \
  "SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL")
shipped=$(find packages/database/prisma/migrations -mindepth 1 -maxdepth 1 -type d | wc -l)
[ "$applied" -eq "$shipped" ] || die "migrations applied: $applied, shipped: $shipped"
log "fresh database: pgvector present, $applied/$shipped migrations applied as plan_migrator"
owner=$(compose exec -T postgres psql -U postgres -d plan -tAc \
  "SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'public'")
[ "$owner" = plan_migrator ] || die "tables owned by '$owner', expected plan_migrator only"

# --- 6. Ports -------------------------------------------------------------------------------------------------------
log "host ports: only 80/443 (nginx) may answer"
for port in 3000 3310 4000 4100 5432 6379 8080 8090 8333 9000 9090 9093 9100 9333 1025 8025; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then die "port $port is reachable from the host"; fi
done
for port in 80 443; do
  (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null || die "nginx port $port is not reachable"
done
# Keycloak administration: never through the public identity host, only on the loopback listener.
for path in /admin/ /admin/master/console/ /realms/master/protocol/openid-connect/token; do
  code=$(curl -sS -o /dev/null -w '%{http_code}' --cacert "$SMOKE_CA_FILE" "https://$AUTH_DOMAIN$path")
  [ "$code" = 404 ] || die "https://$AUTH_DOMAIN$path answers $code publicly (expected 404)"
done
code=$(curl -sS -o /dev/null -w '%{http_code}' "http://localhost:8081/admin/master/console/")
[ "$code" = 200 ] || die "admin console on the loopback listener answers $code"
docker inspect --format '{{json .HostConfig.PortBindings}}' "$(compose ps -q nginx)" | grep -q '"8081/tcp":\[{"HostIp":"127.0.0.1"' ||
  die "keycloak admin port is not bound to 127.0.0.1"
log "keycloak admin: 404 on the public host, console on 127.0.0.1:8081 only"

# --- 7. Playwright through nginx ----------------------------------------------------------------------------------------
log "Playwright subset through nginx"
mkdir -p "$HOME/.pki/nssdb"
[ -f "$HOME/.pki/nssdb/cert9.db" ] || certutil -d "sql:$HOME/.pki/nssdb" -N --empty-password
certutil -d "sql:$HOME/.pki/nssdb" -A -t 'C,,' -n plan-ci-ca -i "$OUT/ca/ca.crt"
NODE_EXTRA_CA_CERTS="$OUT/ca/ca.crt" \
  E2E_NO_SERVER=1 \
  E2E_PROD_LIKE_BASE_URL="https://$DOMAIN" \
  E2E_PROD_BASE_URL="https://$DOMAIN" \
  E2E_PROD_LIKE_AUTH_URL="https://$AUTH_DOMAIN" \
  E2E_PROD_LIKE_KC_ADMIN_URL="http://localhost:8081" \
  E2E_PROD_LIKE_KC_ADMIN=ci-admin \
  E2E_PROD_LIKE_KC_ADMIN_PASSWORD="$KC_ADMIN_PASSWORD" \
  E2E_OUTPUT_DIR=test-results/prod-like \
  PLAYWRIGHT_HTML_OUTPUT_DIR=playwright-report/prod-like \
  pnpm exec playwright test --project=prod-like --project=prod-no-devtools --workers=1

# --- 8. Upgrade and image rollback ------------------------------------------------------------------------------------
running_version() {
  local svc version
  for svc in api worker web; do
    version=$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' \
      "$(compose ps -q "$svc")")
    printf '%s=%s ' "$svc" "$version"
  done
}
log "deploy ci-b over ci-a (existing database, real pre-deploy backup)"
scripts/deploy/deploy.sh ci-b
[ "$(running_version)" = "api=ci-b worker=ci-b web=ci-b " ] || die "after deploy: $(running_version)"
compose --profile backup run --rm --no-deps --entrypoint sh backup -c \
  'test -s /textfile/backup_last_success.prom && ls -la /backups && find /backups -type f | grep -q .' ||
  die "the pre-deploy backup left no backup set or no success metric"
log "pre-deploy backup: backup set written, backup_last_success.prom present"
log "rollback to the previous image tag"
scripts/deploy/rollback.sh
[ "$(running_version)" = "api=ci-a worker=ci-a web=ci-a " ] || die "after rollback: $(running_version)"
[ "$(cat "$PLAN_STATE_DIR/current_tag")" = ci-a ] || die "state not updated by rollback"

# A release whose containers never become healthy: deploy.sh must put the previous good tag back by itself and keep
# the recorded tags. ci-bad = the ci-b images with a web healthcheck that always fails.
log "failed health wait -> automatic rollback"
for target in api worker migrate; do docker tag "$REG/$target:ci-b" "$REG/$target:ci-bad"; done
printf 'FROM %s\nHEALTHCHECK --interval=3s --timeout=2s --start-period=0s --retries=2 CMD ["false"]\n' "$REG/web:ci-b" |
  docker build -q -t "$REG/web:ci-bad" - >/dev/null
set +e
PLAN_WAIT_TIMEOUT=240 scripts/deploy/deploy.sh ci-bad
code=$?
set -e
[ "$code" != 0 ] || die "deploy of a release that never becomes healthy succeeded"
[ "$(running_version)" = "api=ci-a worker=ci-a web=ci-a " ] || die "after failed deploy: $(running_version)"
[ "$(cat "$PLAN_STATE_DIR/current_tag")" = ci-a ] || die "failed deploy changed current_tag"
[ "$(cat "$PLAN_STATE_DIR/previous_tag")" = ci-b ] || die "failed deploy changed previous_tag"
log "failed deploy rolled back to ci-a automatically; recorded tags unchanged"

# --- 9. Edge mode ---------------------------------------------------------------------------------------------------
# The shared-host topology: an edge proxy (OpenLiteSpeed in production; a throw-away nginx on the runner's host network
# here) owns 443, terminates TLS, sends HSTS and appends the visitor address to X-Forwarded-For; PLAN's nginx listens
# on 127.0.0.1:EDGE_PORT only. The dummy edge takes the visitor address from X-CI-Client (the runner has one source
# address), exactly where a real edge uses its TCP peer.
log "edge mode: switch the deployment (network subnet changes, so the stack is recreated; volumes are kept)"
compose --profile monitoring --profile backup down --remove-orphans
printf 'PLAN_PROXY_MODE=edge\nEDGE_PORT=8090\n' >>"$PLAN_ENV_FILE"
scripts/deploy/deploy.sh ci-a # smoke.sh runs against 127.0.0.1:8090
for port in 80 443; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then die "edge mode: port $port is published by the stack"; fi
done
cat >"$OUT/edge.conf" <<'NGINX'
events {}
http {
  map $http_x_ci_client $visitor { "" $remote_addr; default $http_x_ci_client; }
  map $http_x_forwarded_for $xff_prefix { "" ""; default "$http_x_forwarded_for, "; }
  server {
    # Loopback only: some GitHub runners hold 127.0.0.2:443 (outbound-proxy), which blocks 0.0.0.0:443.
    listen 127.0.0.1:443 ssl;
    server_name _;
    ssl_certificate /tls/fullchain.pem;
    ssl_certificate_key /tls/privkey.pem;
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    location / {
      proxy_pass http://127.0.0.1:8090;
      proxy_http_version 1.1;
      proxy_set_header Host $host;
      proxy_set_header X-Forwarded-For "$xff_prefix$visitor";
      proxy_set_header X-Forwarded-Proto https;
    }
  }
}
NGINX
docker run -d --name plan-ci-edge --network host -v "$OUT/edge.conf:/etc/nginx/nginx.conf:ro" -v "$OUT/tls:/tls:ro" \
  "$(grep -m1 -o 'nginx:[^ ]*@sha256:[0-9a-f]*' infrastructure/docker-compose.prod.yml)" >/dev/null
for _ in $(seq 1 30); do
  curl -sS -o /dev/null --cacert "$SMOKE_CA_FILE" "https://$DOMAIN/health" 2>/dev/null && break
  sleep 1
done
edge_curl() { curl -sS --cacert "$SMOKE_CA_FILE" "$@"; }
[ "$(edge_curl -o /dev/null -w '%{http_code}' "https://$DOMAIN/login")" = 200 ] || die "edge: /login is not 200"
hsts=$(edge_curl -D - -o /dev/null "https://$DOMAIN/login" | tr -d '\r' | grep -ci '^strict-transport-security:' || true)
[ "$hsts" = 1 ] || die "edge: HSTS sent $hsts times (expected once, by the edge)"
discovery=$(edge_curl "https://$AUTH_DOMAIN/realms/plan/.well-known/openid-configuration")
printf '%s' "$discovery" | grep -q "\"issuer\":\"https://$AUTH_DOMAIN/realms/plan\"" || die "edge: wrong OIDC issuer"
[ "$(edge_curl -o /dev/null -w '%{http_code}' "https://$AUTH_DOMAIN/admin/")" = 404 ] || die "edge: admin is public"
# RFC 9728 path-suffixed discovery of the MCP metadata reaches the API (not the web app's sign-in redirect).
mcp_org=00000000-0000-4000-8000-000000000001
prm_status=$(edge_curl -o "$OUT/mcp-prm.json" -w '%{http_code}' \
  "https://$DOMAIN/.well-known/oauth-protected-resource/api/v1/mcp/$mcp_org")
[ "$prm_status" = 200 ] || die "edge: MCP protected-resource metadata (path-suffixed) answered $prm_status, not 200"
grep -q "\"resource\":\"https://$DOMAIN/api/v1/mcp/$mcp_org\"" "$OUT/mcp-prm.json" ||
  die "edge: MCP protected-resource metadata names the wrong resource"

# Sign-in limit (plan_signin: 5 r/s, burst 20) is per VISITOR: visitor A exhausts it, visitor B is unaffected, and
# visitor C claiming to be A in its own X-Forwarded-For is still C (only the hop the edge appended counts).
signin() { edge_curl -o /dev/null -w '%{http_code}\n' -H "X-CI-Client: $1" "${@:2}" "https://$DOMAIN/auth/login"; }
limited=0
for _ in $(seq 1 60); do
  [ "$(signin 198.51.100.10)" = 429 ] && limited=$((limited + 1))
done
[ "$limited" -gt 0 ] || die "edge: visitor A was never rate limited (all visitors would share one bucket otherwise)"
[ "$(signin 198.51.100.20)" != 429 ] || die "edge: visitor B was limited by visitor A's requests"
[ "$(signin 198.51.100.30 -H 'X-Forwarded-For: 198.51.100.10')" != 429 ] ||
  die "edge: a visitor-supplied X-Forwarded-For was trusted"
logs=$(compose logs --no-color nginx)
for ip in 198.51.100.10 198.51.100.20 198.51.100.30; do
  grep -q "$ip - " <<<"$logs" ||
    die "edge: nginx did not see visitor $ip as the client address"
done
log "edge mode: TLS + HSTS at the edge only, per-visitor sign-in limits ($limited x 429 for A, none for B/C)"
# --- 10. Separate services --------------------------------------------------------------------------------------------
log "separate services: rollout order (backup, migration, API)"
probe=99990101000000_ci_probe
printf 'FROM %s\nUSER root\nRUN mkdir prisma/migrations/%s && echo "SELECT 1;" >prisma/migrations/%s/migration.sql\nUSER node\n' \
  "$REG/migrate:ci-a" "$probe" "$probe" | docker build -q -t "$REG/migrate:ci-split" - >/dev/null
printf 'FROM %s\nUSER root\nRUN echo %s >schema-head\nUSER node\n' "$REG/api:ci-a" "$probe" |
  docker build -q -t "$REG/api:ci-split" - >/dev/null
# Reads the whole log: `docker logs | grep -q` stops at the first match and pipefail then reports the closed pipe.
logged() { docker logs "$1" 2>&1 | grep -E "$2" >/dev/null; }
health() { docker inspect -f '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$1"; }
PLAN_IMAGE_TAG=ci-split compose run -d --no-deps --name split-api -e SCHEMA_WAIT=true api >/dev/null
sleep 15
[ "$(health split-api)" != running/healthy ] || die "the new API served before its migration"
logged split-api 'waiting for (migration|the database: 42501)' || die "the new API is not waiting for the schema"
compose --profile backup run -d --no-deps --name split-backup -v plan-ci-requests:/requests \
  -e BACKUP_REQUEST_DIR=/requests -e BACKUP_DAILY_AT=2359 --entrypoint /opt/plan-backup/serve.sh backup >/dev/null
PLAN_IMAGE_TAG=ci-split compose run -d --no-deps --name split-release -v plan-ci-requests:/requests \
  -e BACKUP_REQUEST_DIR=/requests migrate node release.mjs >/dev/null
for _ in $(seq 1 90); do
  [ "$(health split-api)" = running/healthy ] && break
  sleep 2
done
[ "$(health split-api)" = running/healthy ] || die "the new API did not start after the migration"
logged split-release 'backup done' || die "the release did not wait for a backup"
docker exec split-release node -e "fetch('http://127.0.0.1:4200/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" ||
  die "the release service is not healthy"
[ "$(docker run --rm --entrypoint cat "$REG/api:ci-a" release-version)" = "$(sed -n 's/^## \[\([0-9][^]]*\)\].*/v\1/p' CHANGELOG.md | head -n 1)" ] ||
  die "wrong release name in the api image"

docker build -q -t "$REG/nginx:ci" infrastructure/nginx >/dev/null
docker build -q -t "$REG/keycloak:ci" infrastructure/keycloak >/dev/null
docker run --rm --entrypoint sh "$REG/keycloak:ci" -c \
  'test -r /opt/keycloak/data/import/realm-prod.json && test -r /opt/keycloak/themes/plan/login/theme.properties' ||
  die "keycloak image: realm or theme missing"
docker run -d --name split-nginx --network "${COMPOSE_PROJECT_NAME}_plan" -p 127.0.0.1:8097:8080 \
  -e PLAN_DOMAIN=$DOMAIN -e AUTH_DOMAIN=$AUTH_DOMAIN -e FILES_DOMAIN=$FILES_DOMAIN \
  -e INTERNAL_PROXY_SECRET="$(env_get INTERNAL_PROXY_SECRET)" -e EDGE_TRUSTED_PROXY=172.30.0.0/24 "$REG/nginx:ci" >/dev/null
for _ in $(seq 1 30); do
  [ "$(health split-nginx)" = running/healthy ] && break
  sleep 1
done
split_status() { curl -sS -o /dev/null -w '%{http_code}' -H "Host: $1" "http://127.0.0.1:8097$2"; }
[ "$(split_status $DOMAIN /login)" = 200 ] || die "nginx image: /login is not 200"
[ "$(split_status $AUTH_DOMAIN /admin/)" = 404 ] || die "nginx image: admin is public"
# The administration listener answers its own container only, whatever a neighbour on the network claims to be.
neighbour=$(compose exec -T api node -e "fetch('http://split-nginx:8081/admin/', { headers: { 'x-forwarded-for': '127.0.0.1' }, redirect: 'manual' }).then((r) => console.log(r.status), () => console.log('error'))" | tr -d '\r')
[ "$neighbour" = 403 ] || die "nginx image: the admin listener answered a neighbour with $neighbour"
inside=$(docker exec split-nginx sh -c "wget -S -O /dev/null http://127.0.0.1:8081/admin/ 2>&1" || true)
if grep -q ' 403 ' <<<"$inside"; then die "nginx image: the admin listener refuses its own container"; fi
[ "$(split_status $DOMAIN /metrics)" = 404 ] || die "nginx image: metrics are public"
curl -sS -D - -o /dev/null -H "Host: $DOMAIN" http://127.0.0.1:8097/login | tr -d '\r' |
  grep -ci '^strict-transport-security: max-age=31536000' | grep -qx 1 || die "nginx image: HSTS is not sent once"
docker rm -f split-api split-release split-backup split-nginx >/dev/null
docker volume rm plan-ci-requests >/dev/null
log "separate services: ordered rollout, backup before migration, images self-contained"
log "prod-like drill passed (fresh install, smoke, E2E subset, upgrade + backup, rollback, failed-deploy rollback, edge mode, separate services)"
