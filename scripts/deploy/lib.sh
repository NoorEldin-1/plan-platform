#!/usr/bin/env bash
# Shared helpers of scripts/deploy/{deploy,rollback,smoke}.sh (task 4.10). Sourced, never executed.
#
# Inputs (environment):
#   PLAN_ENV_FILE           required: the deployment env file (a filled copy of .env.production.example / .env.staging.example)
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

# Last value of KEY in the env file (quotes stripped). Empty when absent.
env_get() {
  local key=$1 line
  line=$(grep -E "^${key}=" "$PLAN_ENV_FILE" | tail -n 1 || true)
  line=${line#*=}
  line=${line%\"}
  line=${line#\"}
  printf '%s' "$line"
}

compose() {
  local files=(-f "$PLAN_COMPOSE_FILE")
  if [ -n "${PLAN_COMPOSE_OVERRIDE:-}" ]; then files+=(-f "$PLAN_COMPOSE_OVERRIDE"); fi
  docker compose --env-file "$PLAN_ENV_FILE" "${files[@]}" "$@"
}

# Refuses an env file that is missing, still holds template placeholders or development values, or enables a test
# double / dev surface. Production processes never run with mocks (each app also refuses them at startup).
validate_env_file() {
  [ -n "${PLAN_ENV_FILE:-}" ] || die "PLAN_ENV_FILE is not set"
  [ -f "$PLAN_ENV_FILE" ] || die "PLAN_ENV_FILE does not exist: $PLAN_ENV_FILE"
  case "$PLAN_ENV_FILE" in
    "$PLAN_ROOT"/*) log "warning: the env file lives inside the repository checkout; keep secrets outside it" ;;
  esac
  local bad
  bad=$(grep -nE '^[A-Z][A-Z0-9_]*=' "$PLAN_ENV_FILE" | grep -vE '^[0-9]+:EMAIL_FROM=' |
    grep -E '=.*(<|change-me|dev-only|_dev(@|$|:))' || true)
  [ -z "$bad" ] || die "the env file still has template or development values:
$(printf '%s\n' "$bad" | cut -d= -f1)"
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

# Waits for the application services of the CURRENT tag to be healthy.
start_apps() {
  local tag=$1
  log "starting application images $tag"
  PLAN_IMAGE_TAG=$tag compose up -d --wait --wait-timeout "${PLAN_WAIT_TIMEOUT:-600}" --no-deps api worker web ||
    die "application services did not become healthy"
}
