#!/bin/sh
# Smoke test of a deployment from the outside, through its public names: for installations without the compose stack
# that smoke.sh needs (separate services). Run by the `smoke` job of .gitlab-ci.yml. Reads only. POSIX sh and curl.
#   PLAN_DOMAIN=... AUTH_DOMAIN=... [SMOKE_WAIT_SECONDS=600] scripts/deploy/smoke-public.sh
set -eu
: "${PLAN_DOMAIN:?}" "${AUTH_DOMAIN:?}"
failures=0
status_of() { curl -sS -o /dev/null -w '%{http_code}' --max-time 20 --proto '=https' "$1" 2>/dev/null || true; }
expect() { # <status> <url>
  got=$(status_of "$2")
  if [ "$got" = "$1" ]; then
    echo "  ok    $2 -> $got"
  else
    echo "  FAIL  $2 -> ${got:-no answer} (expected $1)"
    failures=$((failures + 1))
  fi
}

waited=0
until [ "$(status_of "https://$PLAN_DOMAIN/api/v1/version")" = 200 ]; do
  if [ "$waited" -ge "${SMOKE_WAIT_SECONDS:-600}" ]; then
    echo "the API does not answer after ${waited}s" >&2
    exit 1
  fi
  sleep 10
  waited=$((waited + 10))
done

expect 200 "https://$PLAN_DOMAIN/guide"
expect 200 "https://$PLAN_DOMAIN/login"
expect 200 "https://$PLAN_DOMAIN/api/v1/version"
expect 401 "https://$PLAN_DOMAIN/api/v1/me"
expect 404 "https://$PLAN_DOMAIN/metrics"
expect 404 "https://$PLAN_DOMAIN/api/metrics"
expect 404 "https://$PLAN_DOMAIN/api/v1/ready"
expect 200 "https://$AUTH_DOMAIN/realms/plan/.well-known/openid-configuration"
expect 404 "https://$AUTH_DOMAIN/admin"
expect 404 "https://$AUTH_DOMAIN/realms/master/protocol/openid-connect/token"
if [ "$failures" -gt 0 ]; then
  echo "smoke: $failures failure(s)"
  exit 1
fi
echo "smoke passed"
