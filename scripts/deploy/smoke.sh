#!/usr/bin/env bash
# Post-deploy smoke tests (task 4.10). Exercises the deployment the way users reach it (through nginx, over https)
# plus the internal readiness endpoints, and checks the exposure rules. Exit 1 on the first failure.
#
#   PLAN_ENV_FILE=/etc/plan/.env.production scripts/deploy/smoke.sh
#
# SMOKE_CA_FILE (optional): a CA bundle for curl (the CI job's self-signed CA). Never use --insecure.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/deploy/lib.sh
. "$HERE/lib.sh"

[ -n "${PLAN_ENV_FILE:-}" ] && [ -f "$PLAN_ENV_FILE" ] || die "PLAN_ENV_FILE is not set or missing"
PLAN_DOMAIN=$(env_get PLAN_DOMAIN)
AUTH_DOMAIN=$(env_get AUTH_DOMAIN)
FILES_DOMAIN=$(env_get FILES_DOMAIN)
HTTP_PORT=$(env_get HTTP_PORT)
HTTPS_PORT=$(env_get HTTPS_PORT)
HTTP_PORT=${HTTP_PORT:-80}
HTTPS_PORT=${HTTPS_PORT:-443}
WEB="https://$PLAN_DOMAIN:$HTTPS_PORT"
AUTH="https://$AUTH_DOMAIN:$HTTPS_PORT"
FILES="https://$FILES_DOMAIN:$HTTPS_PORT"

CURL=(curl -sS --max-time 20 --proto '=http,https')
if [ -n "${SMOKE_CA_FILE:-}" ]; then CURL+=(--cacert "$SMOKE_CA_FILE"); fi

failures=0
pass() { printf '  ok    %s\n' "$*" >&2; }
fail() {
  printf '  FAIL  %s\n' "$*" >&2
  failures=$((failures + 1))
}
status_of() { "${CURL[@]}" -o /dev/null -w '%{http_code}' "$@" || printf '000'; }
expect_status() {
  local want=$1 url=$2 got
  got=$(status_of "$url")
  if [ "$got" = "$want" ]; then pass "$url -> $got"; else fail "$url -> $got (expected $want)"; fi
}

log "smoke tests against $WEB"

# 1. HTTP is only a redirect to HTTPS.
location=$("${CURL[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' "http://$PLAN_DOMAIN:$HTTP_PORT/login" || true)
case "$location" in
  "301 https://$PLAN_DOMAIN/login" | "301 https://$PLAN_DOMAIN:$HTTPS_PORT/login") pass "http -> $location" ;;
  *) fail "http://$PLAN_DOMAIN/login -> '$location' (expected 301 to https)" ;;
esac

# 2. The web app, the API and the identity provider answer through the proxy.
expect_status 200 "$WEB/health"
expect_status 200 "$WEB/login"
expect_status 401 "$WEB/api/v1/me"
discovery=$("${CURL[@]}" "$AUTH/realms/plan/.well-known/openid-configuration" || true)
if printf '%s' "$discovery" | grep -q "\"issuer\":\"https://$AUTH_DOMAIN/realms/plan\""; then
  pass "OIDC discovery issuer https://$AUTH_DOMAIN/realms/plan"
else
  fail "OIDC discovery at $AUTH did not return issuer https://$AUTH_DOMAIN/realms/plan"
fi
files_status=$(status_of "$FILES/")
case "$files_status" in
  000 | 5*) fail "$FILES/ -> $files_status (object store not reachable through the proxy)" ;;
  *) pass "$FILES/ -> $files_status (object store reachable)" ;;
esac

# 3. Security headers on the web host.
headers=$("${CURL[@]}" -D - -o /dev/null "$WEB/login" | tr -d '\r' | tr '[:upper:]' '[:lower:]' || true)
# HSTS is the proxy's; every other security header belongs to the apps (task 4.8a).
if printf '%s\n' "$headers" | grep -q '^strict-transport-security: max-age=31536000'; then pass "header HSTS"; else fail "missing HSTS"; fi
if printf '%s\n' "$headers" | grep -q '^x-powered-by:'; then fail "x-powered-by leaks"; else pass "no x-powered-by"; fi

# 4. Internal surfaces stay internal: /metrics and readiness details are never served publicly; no dev tools.
expect_status 404 "$WEB/metrics"
expect_status 404 "$WEB/api/v1/metrics"
expect_status 404 "$WEB/ready"
expect_status 404 "$AUTH/metrics"
expect_status 404 "$FILES/metrics"
expect_status 404 "$WEB/components"

# 5. WebSocket upgrade through the proxy (socket.io endpoint of the API).
ws=$("${CURL[@]}" --http1.1 -i -N --max-time 5 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H "Origin: https://$PLAN_DOMAIN" \
  "$WEB/realtime/?EIO=4&transport=websocket" 2>/dev/null | head -n 1 | tr -d '\r' || true)
case "$ws" in
  *" 101"*) pass "websocket upgrade: $ws" ;;
  *) fail "websocket upgrade through the proxy: '$ws' (expected 101)" ;;
esac

# 6. Readiness of the API and the worker on the internal network (all dependencies, incl. object store + scanner).
for svc in api:4000 worker:4100; do
  name=${svc%%:*}
  port=${svc##*:}
  if compose exec -T "$name" node -e "fetch('http://127.0.0.1:$port/ready').then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))"; then
    pass "$name /ready"
  else
    fail "$name /ready is not 200"
  fi
done

# 7. Exposure: only nginx publishes host ports.
published=$(compose ps --format '{{.Service}} {{.Ports}}' | grep -- '->' | grep -v '^nginx ' || true)
if [ -z "$published" ]; then pass "only nginx publishes ports"; else fail "services publish ports: $published"; fi

if [ "$failures" -gt 0 ]; then
  log "smoke tests: $failures failure(s)"
  exit 1
fi
log "smoke tests passed"
