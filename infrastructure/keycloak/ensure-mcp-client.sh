#!/usr/bin/env bash
# Creates or updates the `plan-mcp` public OAuth client (MCP clients such as claude.ai) in a RUNNING Keycloak realm,
# and the two realm settings it depends on. The realm import only runs on an empty Keycloak, so an existing deployment
# gets changes through this script. Idempotent: everything is read from realm-prod.json and applied with kcadm inside
# the container. People who connected an app before consent was required have to connect it once more.
#
#   PLAN_ENV_FILE=/etc/plan/.env.production infrastructure/keycloak/ensure-mcp-client.sh
#   KC_CONTAINER=<container> infrastructure/keycloak/ensure-mcp-client.sh      # the container knows its own admin
#
# Env: PLAN_ENV_FILE (KEYCLOAK_ADMIN_USER / KEYCLOAK_ADMIN_PASSWORD; without it the container's own
#      KC_BOOTSTRAP_ADMIN_* are used), KC_CONTAINER (default plan-prod-keycloak-1), KC_REALM (default plan).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ENV_FILE=${PLAN_ENV_FILE:-}
KC_CONTAINER=${KC_CONTAINER:-plan-prod-keycloak-1}
KC_REALM=${KC_REALM:-plan}

# from_realm <python expression over `realm` and `client`>: prints it as JSON
from_realm() {
  python3 -I - "$HERE/realm-prod.json" "$1" <<'PY'
import json, sys
realm = json.load(open(sys.argv[1], encoding='utf-8'))
client = next(c for c in realm['clients'] if c['clientId'] == 'plan-mcp')
print(json.dumps(eval(sys.argv[2], {'realm': realm, 'client': client})))
PY
}

kc() { docker exec -i "$KC_CONTAINER" /opt/keycloak/bin/kcadm.sh "$@"; }

if [ -n "$ENV_FILE" ]; then
  env_get() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }
  ADMIN_USER=$(env_get KEYCLOAK_ADMIN_USER)
  ADMIN_PASSWORD=$(env_get KEYCLOAK_ADMIN_PASSWORD)
  [ -n "$ADMIN_USER" ] && [ -n "$ADMIN_PASSWORD" ] || { echo "admin credentials missing in $ENV_FILE" >&2; exit 1; }
  KC_PW="$ADMIN_PASSWORD" docker exec -i -e KC_PW "$KC_CONTAINER" sh -c \
    '/opt/keycloak/bin/kcadm.sh config credentials --server http://localhost:8080 --realm master --user "$1" --password "$KC_PW"' \
    _ "$ADMIN_USER" >/dev/null
else
  # Single quotes on purpose: the variables are the container's and never leave it.
  # shellcheck disable=SC2016
  docker exec -i "$KC_CONTAINER" sh -c \
    '/opt/keycloak/bin/kcadm.sh config credentials --server http://localhost:8080 --realm master --user "${KC_BOOTSTRAP_ADMIN_USERNAME:?}" --password "${KC_BOOTSTRAP_ADMIN_PASSWORD:?}"' \
    >/dev/null
fi

ID=$(kc get clients -r "$KC_REALM" -q clientId=plan-mcp --fields id --format csv --noquotes | head -n1)
if [ -z "$ID" ]; then
  from_realm 'client' | kc create clients -r "$KC_REALM" -f - >/dev/null
  echo "plan-mcp: created"
else
  # Protocol mappers are not replaced by an update: leave them out and add the ones that are missing.
  from_realm '{k: v for k, v in client.items() if k != "protocolMappers"}' |
    kc update "clients/$ID" -r "$KC_REALM" -f - >/dev/null
  HAVE=$(kc get "clients/$ID/protocol-mappers/models" -r "$KC_REALM" --fields name --format csv --noquotes)
  COUNT=$(from_realm 'len(client["protocolMappers"])')
  for ((i = 0; i < COUNT; i++)); do
    NAME=$(from_realm "client['protocolMappers'][$i]['name']" | tr -d '"')
    grep -qxF "$NAME" <<<"$HAVE" && continue
    from_realm "client['protocolMappers'][$i]" |
      kc create "clients/$ID/protocol-mappers/models" -r "$KC_REALM" -f - >/dev/null
    echo "plan-mcp: mapper $NAME added"
  done
  echo "plan-mcp: updated"
fi

# A connected app keeps its session at most this long; without the realm switch the client's own limit is ignored.
from_realm '{k: realm[k] for k in ("offlineSessionMaxLifespanEnabled", "offlineSessionMaxLifespan")}' |
  kc update "realms/$KC_REALM" -f - >/dev/null
echo "realm $KC_REALM: offline session limit set"
