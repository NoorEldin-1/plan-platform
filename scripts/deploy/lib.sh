#!/usr/bin/env bash
# Shared helpers of scripts/deploy/{deploy,rollback,smoke}.sh (task 4.10). Sourced, never executed.
#
# Inputs (environment):
#   PLAN_ENV_FILE           required: the deployment env file (a filled copy of .env.production.example / .env.staging.example)
#   PLAN_APP_ENV_FILE       required: the application env file (a filled copy of .env.app.example); may also be set
#                           inside PLAN_ENV_FILE
#   PLAN_COMPOSE_OVERRIDE   optional: an extra compose file layered on top (the CI prod-like job uses one)
#   COMPOSE_PROJECT_NAME    optional: defaults to the file's `name:` (plan-prod); use plan-staging for staging
# shellcheck shell=bash

PLAN_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
PLAN_COMPOSE_FILE="$PLAN_ROOT/infrastructure/docker-compose.prod.yml"

log() { printf '[deploy %s] %s\n' "$(date -u +%H:%M:%S)" "$*" >&2; }
die() {
  log "ERROR: $*"
  exit 1
}

# Last value of KEY in FILE (quotes stripped). Empty when absent.
file_get() {
  local file=$1 key=$2 line
  [ -f "$file" ] || return 0
  line=$(grep -E "^${key}=" "$file" | tail -n 1 || true)
  line=${line#*=}
  line=${line%\"}
  line=${line#\"}
  printf '%s' "$line"
}

app_env_file() {
  local f=${PLAN_APP_ENV_FILE:-}
  [ -n "$f" ] || f=$(file_get "$PLAN_ENV_FILE" PLAN_APP_ENV_FILE)
  printf '%s' "$f"
}

# Value of KEY as compose sees it: the application file wins over the deployment file (later --env-file).
env_get() {
  local v
  v=$(file_get "$(app_env_file)" "$1")
  [ -n "$v" ] || v=$(file_get "$PLAN_ENV_FILE" "$1")
  printf '%s' "$v"
}

proxy_mode() {
  local m
  m=$(env_get PLAN_PROXY_MODE)
  printf '%s' "${m:-standalone}"
}

compose() {
  local files=(-f "$PLAN_COMPOSE_FILE")
  if [ "$(proxy_mode)" = edge ]; then files+=(-f "$PLAN_ROOT/infrastructure/prod/compose.edge.yml"); fi
  if [ -n "${PLAN_COMPOSE_OVERRIDE:-}" ]; then files+=(-f "$PLAN_COMPOSE_OVERRIDE"); fi
  PLAN_APP_ENV_FILE=$(app_env_file) docker compose --env-file "$PLAN_ENV_FILE" --env-file "$(app_env_file)" \
    "${files[@]}" "$@"
}

# Secrets that belong to the infrastructure only. The application env file (loaded by the api, worker and web
# containers) must never carry them; compose passes each app container only its own role's connection string.
INFRA_ONLY_KEYS='POSTGRES_SUPERUSER_PASSWORD PLAN_MIGRATOR_PASSWORD PLAN_APP_PASSWORD PLAN_WORKER_PASSWORD
PLAN_BACKUP_DB_PASSWORD KEYCLOAK_DB_PASSWORD KEYCLOAK_ADMIN_USER KEYCLOAK_ADMIN_PASSWORD VALKEY_PASSWORD
GRAFANA_ADMIN_PASSWORD BACKUP_ENCRYPTION_KEY_HOST_FILE BACKUP_ENCRYPTION_KEY_FILE DATABASE_MIGRATION_URL
BACKUP_DATABASE_URL KEYCLOAK_DATABASE_URL'

# Refuses an env file that is missing, still holds template placeholders or development values, or enables a test
# double / dev surface. Production processes never run with mocks (each app also refuses them at startup).
validate_env_file() {
  [ -n "${PLAN_ENV_FILE:-}" ] || die "PLAN_ENV_FILE is not set"
  [ -f "$PLAN_ENV_FILE" ] || die "PLAN_ENV_FILE does not exist: $PLAN_ENV_FILE"
  local app
  app=$(app_env_file)
  [ -n "$app" ] || die "PLAN_APP_ENV_FILE is not set (environment or deployment file)"
  [ -f "$app" ] || die "PLAN_APP_ENV_FILE does not exist: $app"
  local f bad
  for f in "$PLAN_ENV_FILE" "$app"; do
    case "$f" in
      "$PLAN_ROOT"/*) log "warning: $f lives inside the repository checkout; keep secrets outside it" ;;
    esac
    bad=$(grep -nE '^[A-Z][A-Z0-9_]*=' "$f" | grep -vE '^[0-9]+:EMAIL_FROM=' |
      grep -E '=.*(<|change-me|dev-only|_dev(@|$|:))' || true)
    [ -z "$bad" ] || die "$f still has template or development values:
$(printf '%s\n' "$bad" | cut -d= -f1)"
  done
  local key leaked=''
  for key in $INFRA_ONLY_KEYS; do
    if grep -qE "^${key}=" "$app"; then leaked="$leaked $key"; fi
  done
  [ -z "${leaked:-}" ] || die "the application env file must not hold infrastructure secrets:$leaked"
  case "$(proxy_mode)" in
    standalone | edge) ;;
    *) die "PLAN_PROXY_MODE must be standalone or edge" ;;
  esac
  [ "$(env_get NODE_ENV)" = production ] || die "NODE_ENV must be production (staging too)"
  case "$(env_get NEXT_PUBLIC_ENABLE_DEV_TOOLS)" in
    '' | false | 0) ;;
    *) die "NEXT_PUBLIC_ENABLE_DEV_TOOLS must be false" ;;
  esac
  local mock
  for mock in SOCIAL_MOCK_PROVIDER_URL AI_MOCK_URL AI_MOCK_INPROCESS AI_MOCK_ALLOW_PRODUCTION \
    AUTOMATION_OUTBOUND_ALLOW_PRIVATE AUTOMATION_OUTBOUND_ALLOW_PRIVATE_IN_PRODUCTION; do
    [ -z "$(env_get "$mock")" ] || die "$mock must not be set in a deployment (test double)"
  done
  local key
  for key in PLAN_DOMAIN AUTH_DOMAIN FILES_DOMAIN TLS_CERT_DIR APP_URL OIDC_ISSUER SESSION_SECRET \
    POSTGRES_SUPERUSER_PASSWORD PLAN_MIGRATOR_PASSWORD PLAN_APP_PASSWORD PLAN_WORKER_PASSWORD; do
    [ -n "$(env_get "$key")" ] || die "$key is required"
  done
  [ -f "$(env_get TLS_CERT_DIR)/fullchain.pem" ] || die "TLS_CERT_DIR has no fullchain.pem"
  [ -f "$(env_get TLS_CERT_DIR)/privkey.pem" ] || die "TLS_CERT_DIR has no privkey.pem"
}

state_dir() {
  local dir
  dir=${PLAN_STATE_DIR:-$(env_get PLAN_STATE_DIR)}
  [ -n "$dir" ] || die "PLAN_STATE_DIR is not set"
  mkdir -p "$dir"
  printf '%s' "$dir"
}
state_get() {
  local f
  f="$(state_dir)/$1"
  if [ -f "$f" ]; then cat "$f"; fi
}
state_set() { printf '%s\n' "$2" >"$(state_dir)/$1"; }

registry() {
  local r
  r=$(env_get PLAN_IMAGE_REGISTRY)
  printf '%s' "${r:-plan}"
}

# Makes sure the application images of TAG exist locally (pulls them from the registry otherwise).
ensure_images() {
  local tag=$1 reg img missing=0
  reg=$(registry)
  for img in api worker web migrate; do
    docker image inspect "$reg/$img:$tag" >/dev/null 2>&1 || missing=1
  done
  if [ "$missing" = 1 ]; then
    log "pulling images $reg/{api,worker,web,migrate}:$tag"
    PLAN_IMAGE_TAG=$tag compose pull api worker web migrate || die "images for tag $tag are not available"
  fi
}

# ensure_data_services <recreate|keep>: starts the data services and waits until they are healthy.
#   recreate  plain `up -d --wait`: a container whose image, env or healthcheck drifted from the compose file is
#             recreated (deploy.sh: image pins, env changes and healthcheck changes must reach running containers).
#   keep      `--no-recreate`: only stopped services are started, running containers are never touched (rollback.sh).
# Returns non-zero (no exit) when they do not become healthy; the caller decides: deploy.sh dies, rollback.sh warns
# and still starts the previous release.
ensure_data_services() {
  local mode=${1:-} flag=()
  case $mode in
    recreate) ;;
    keep) flag=(--no-recreate) ;;
    *) die "ensure_data_services: mode must be recreate or keep (got: ${mode:-none})" ;;
  esac
  compose up -d ${flag[@]+"${flag[@]}"} --wait --wait-timeout "${PLAN_WAIT_TIMEOUT:-600}" postgres valkey seaweedfs
}

# ClamAV (clamd) unhealthy before an `up`: restart it and wait, bounded by PLAN_CLAMAV_WAIT seconds (default 300), for
# its healthcheck (clamd answering PING). Never fatal here: the worker does not wait for ClamAV (uploads stay "scan
# pending" and are retried), and a later `up --wait` still reports a ClamAV that never recovers. No container yet
# (first deployment): nothing to do, `up` creates it.
ensure_clamav() {
  local id status waited=0 limit=${PLAN_CLAMAV_WAIT:-300}
  id=$(compose ps -q clamav 2>/dev/null || true)
  [ -n "$id" ] || return 0
  status=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo unknown)
  [ "$status" = healthy ] && return 0
  log "clamav is $status: restarting it (waiting up to ${limit}s for clamd)"
  compose restart clamav >/dev/null || { log "WARNING: clamav restart failed"; return 0; }
  while [ "$waited" -lt "$limit" ]; do
    status=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo unknown)
    if [ "$status" = healthy ]; then
      log "clamav healthy again after ${waited}s"
      return 0
    fi
    sleep 5
    waited=$((waited + 5))
  done
  log "WARNING: clamav still $status after ${limit}s; uploads stay scan pending until clamd answers"
}

# Waits for the application services of the CURRENT tag to be healthy.
start_apps() {
  local tag=$1
  log "starting application images $tag"
  PLAN_IMAGE_TAG=$tag compose up -d --wait --wait-timeout "${PLAN_WAIT_TIMEOUT:-600}" --no-deps api worker web ||
    die "application services did not become healthy"
}
