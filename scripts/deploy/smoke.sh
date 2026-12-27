#!/usr/bin/env bash
# Post-deploy smoke tests (task 4.10). Exercises the deployment the way users reach it (through nginx, over https)
# plus the internal readiness endpoints, and checks the exposure rules. Exit 1 on the first failure.
#
#   PLAN_ENV_FILE=/etc/plan/.env.production PLAN_APP_ENV_FILE=/etc/plan/app.env scripts/deploy/smoke.sh
#
# SMOKE_CA_FILE (optional): a CA bundle for curl (the CI job's self-signed CA). Never use --insecure.
# Edge mode (PLAN_PROXY_MODE=edge): the checks target nginx's loopback port (EDGE_PORT, plain HTTP; the public names
# are pinned to 127.0.0.1 with --connect-to, so the public DNS and the edge are not involved). HSTS and the http->https
# redirect belong to the edge then (nginx must send no HSTS there).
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
MODE=$(proxy_mode)
CURL=(curl -sS --max-time 20 --proto '=http,https')
if [ "$MODE" = edge ]; then
  EDGE_PORT=$(env_get EDGE_PORT)
  EDGE_PORT=${EDGE_PORT:-8090}
  WEB="http://$PLAN_DOMAIN"
  AUTH="http://$AUTH_DOMAIN"
  FILES="http://$FILES_DOMAIN"
  CURL+=(--connect-to "::127.0.0.1:$EDGE_PORT")
else
  WEB="https://$PLAN_DOMAIN:$HTTPS_PORT"
  AUTH="https://$AUTH_DOMAIN:$HTTPS_PORT"
  FILES="https://$FILES_DOMAIN:$HTTPS_PORT"
fi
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

# 1. HTTP is only a redirect to HTTPS (standalone; in edge mode the edge redirects).
if [ "$MODE" = edge ]; then
  pass "edge mode: http->https redirect and HSTS are the edge's"
else
location=$("${CURL[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' "http://$PLAN_DOMAIN:$HTTP_PORT/login" || true)
case "$location" in
  "301 https://$PLAN_DOMAIN/login" | "301 https://$PLAN_DOMAIN:$HTTPS_PORT/login") pass "http -> $location" ;;
  *) fail "http://$PLAN_DOMAIN/login -> '$location' (expected 301 to https)" ;;
esac
fi

# 2. The web app, the API and the identity provider answer through the proxy.
expect_status 200 "$WEB/health"
expect_status 200 "$WEB/login"
expect_status 401 "$WEB/api/v1/me"
# The API runs the release being deployed (deploy.sh sets SMOKE_EXPECT_VERSION to the tag).
if [ -n "${SMOKE_EXPECT_VERSION:-}" ]; then
  running=$("${CURL[@]}" "$WEB/api/v1/version" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' || true)
  if [ "$running" = "$SMOKE_EXPECT_VERSION" ]; then pass "api version $running"; else fail "api version '$running' (expected $SMOKE_EXPECT_VERSION)"; fi
fi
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
hsts=$(printf '%s\n' "$headers" | grep -c '^strict-transport-security:' || true)
if [ "$MODE" = edge ]; then
  # HSTS is set exactly once: by the edge, never by nginx's plain listener.
  if [ "$hsts" = 0 ]; then pass "no HSTS from nginx (edge mode)"; else fail "nginx sends HSTS in edge mode"; fi
elif [ "$hsts" = 1 ] && printf '%s\n' "$headers" | grep -q '^strict-transport-security: max-age=31536000'; then
  pass "header HSTS (once)"
else
  fail "HSTS missing or duplicated ($hsts)"
fi
if printf '%s\n' "$headers" | grep -q '^x-powered-by:'; then fail "x-powered-by leaks"; else pass "no x-powered-by"; fi

# 4. Internal surfaces stay internal: /metrics and readiness details are never served publicly; no dev tools.
expect_status 404 "$WEB/metrics"
expect_status 404 "$WEB/api/v1/metrics"
expect_status 404 "$WEB/ready"
expect_status 404 "$WEB/api/ready"
expect_status 404 "$WEB/api/v1/ready"
expect_status 404 "$AUTH/admin/master/console/"
expect_status 404 "$AUTH/realms/master/protocol/openid-connect/token"
expect_status 404 "$AUTH/metrics"
# The bare identity host sends visitors to the app, never to the tunnel-only administration address.
root=$("${CURL[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' "$AUTH/" || true)
case "$root" in
  "302 https://$PLAN_DOMAIN/") pass "$AUTH/ -> $root" ;;
  *) fail "$AUTH/ -> '$root' (expected 302 to https://$PLAN_DOMAIN/)" ;;
esac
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

# 7. Exposure: only nginx publishes host ports, and the Keycloak administration port is bound to loopback only.
published=$(compose ps --format '{{.Service}} {{.Ports}}' | grep -- '->' | grep -v '^nginx ' || true)
if [ -z "$published" ]; then pass "only nginx publishes ports"; else fail "services publish ports: $published"; fi
admin=$(compose ps --format '{{.Ports}}' nginx | tr ',' '\n' | grep -- '->8081/' || true)
case "$admin" in
  *127.0.0.1:*) pass "keycloak admin port on loopback only" ;;
  *) fail "keycloak admin port not bound to 127.0.0.1: '$admin'" ;;
esac

if [ "$failures" -gt 0 ]; then
  log "smoke tests: $failures failure(s)"
  exit 1
fi
log "smoke tests passed"
