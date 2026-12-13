#!/usr/bin/env bash
# CI `prod-like` drill (task 4.10). Runs ONLY on a disposable GitHub-hosted runner (never a real server, never the
# owner's VPS): the production compose stack from a clean checkout, behind nginx with a self-signed CA.
#
#   1. throw-away CA + certificate (plan.test, auth.plan.test, files.plan.test, mailpit), /etc/hosts entries
#   2. env file = .env.production.example with every placeholder replaced (the template is the source of truth)
#   3. images built twice from infrastructure/prod/Dockerfile: ci-a and ci-b (same code, different version label)
#   4. image checks: non-root user, no devDependencies, no test doubles, no dev tools in the web bundle
#   5. deploy ci-a on an EMPTY database (bootstrap + pgvector + every migration as plan_migrator), smoke.sh
#   6. ports: nothing but nginx answers on the host
#   7. Playwright subset through nginx (prod-like + prod-no-devtools projects), real browser TLS validation
#   8. deploy ci-b (upgrade path on the existing database), then rollback.sh -> ci-a, verified by image labels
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
    compose ps -a >"$OUT/compose-ps.txt" 2>&1 || true
    compose logs --no-color --timestamps >"$OUT/compose-logs.txt" 2>&1 || true
  fi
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
cat >"$OUT/overrides.env" <<ENV
PLAN_IMAGE_REGISTRY=$REG
PLAN_IMAGE_TAG=ci-a
PLAN_DOMAIN=$DOMAIN
AUTH_DOMAIN=$AUTH_DOMAIN
FILES_DOMAIN=$FILES_DOMAIN
TLS_CERT_DIR=$OUT/tls
HTTP_BIND=127.0.0.1
PLAN_STATE_DIR=$PLAN_STATE_DIR
PLAN_SKIP_PREDEPLOY_BACKUP=true
APP_URL=https://$DOMAIN
ALLOWED_ORIGINS=https://$DOMAIN
REALTIME_URL=https://$DOMAIN
OIDC_ISSUER=https://$AUTH_DOMAIN/realms/plan
OIDC_CLIENT_SECRET=$(secret)
OIDC_REDIRECT_URI=https://$DOMAIN/auth/callback
OIDC_POST_LOGOUT_REDIRECT_URI=https://$DOMAIN/login
SESSION_SECRET=$(secret)
INVITATION_SEAL_KEY=$(secret)
INTERNAL_PROXY_SECRET=$(secret)
KEYCLOAK_ADMIN_USER=ci-admin
KEYCLOAK_ADMIN_PASSWORD=$KC_ADMIN_PASSWORD
POSTGRES_SUPERUSER_PASSWORD=$(secret)
PLAN_MIGRATOR_PASSWORD=$(secret)
PLAN_APP_PASSWORD=$(secret)
PLAN_WORKER_PASSWORD=$(secret)
KEYCLOAK_DB_PASSWORD=$(secret)
VALKEY_PASSWORD=$(secret)
PLAN_BACKUP_DB_PASSWORD=$(secret)
S3_ENDPOINT=https://$FILES_DOMAIN
S3_PUBLIC_ENDPOINT=https://$FILES_DOMAIN
S3_ACCESS_KEY=$S3_ACCESS
S3_SECRET_KEY=$S3_SECRET
S3_CONFIG_FILE=$OUT/secrets/s3.json
SOCIAL_TOKEN_ENCRYPTION_KEYS=ci1:$(openssl rand -base64 32)
AUTOMATION_SECRET_KEYS=ci1:$(openssl rand -base64 32)
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_USER=ci
SMTP_PASSWORD=$(secret)
EMAIL_FROM="PLAN CI <no-reply@plan.test>"
METRICS_TOKEN=$METRICS_TOKEN
METRICS_TOKEN_FILE=$OUT/secrets/metrics_token
GRAFANA_ADMIN_PASSWORD=$(secret)
ALERTMANAGER_CONFIG_FILE=$OUT/secrets/alertmanager.yml
BACKUP_ENCRYPTION_KEY_HOST_FILE=$OUT/secrets/backup_key
ENV
keys=$(cut -d= -f1 "$OUT/overrides.env" | paste -sd'|')
grep -vE "^(${keys})=" .env.production.example >"$PLAN_ENV_FILE"
cat "$OUT/overrides.env" >>"$PLAN_ENV_FILE"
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
for missing in INTERNAL_PROXY_SECRET TRUSTED_PROXY_HOPS; do
  env_args=(-e NODE_ENV=production -e INTERNAL_PROXY_SECRET="$(openssl rand -hex 32)" -e TRUSTED_PROXY_HOPS=1)
  [ "$missing" = INTERNAL_PROXY_SECRET ] && env_args=(-e NODE_ENV=production -e TRUSTED_PROXY_HOPS=1)
  [ "$missing" = TRUSTED_PROXY_HOPS ] && env_args=(-e NODE_ENV=production -e INTERNAL_PROXY_SECRET="$(openssl rand -hex 32)")
  set +e
  timeout 60 docker run --rm "${env_args[@]}" "$REG/web:ci-a" >"$OUT/web-missing-$missing.log" 2>&1
  code=$?
  set -e
  [ "$code" != 0 ] && [ "$code" != 124 ] || die "web did not exit non-zero without $missing (code $code)"
  log "web exits $code without $missing"
done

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
for port in 3000 3310 4000 4100 5432 6379 8080 8333 9000 9090 9093 9100 9333 1025 8025; do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then die "port $port is reachable from the host"; fi
done
for port in 80 443; do
  (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null || die "nginx port $port is not reachable"
done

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
log "deploy ci-b over ci-a (existing database)"
scripts/deploy/deploy.sh ci-b
[ "$(running_version)" = "api=ci-b worker=ci-b web=ci-b " ] || die "after deploy: $(running_version)"
log "rollback to the previous image tag"
scripts/deploy/rollback.sh
[ "$(running_version)" = "api=ci-a worker=ci-a web=ci-a " ] || die "after rollback: $(running_version)"
[ "$(cat "$PLAN_STATE_DIR/current_tag")" = ci-a ] || die "state not updated by rollback"
log "prod-like drill passed (fresh install, smoke, E2E subset, upgrade, rollback)"
