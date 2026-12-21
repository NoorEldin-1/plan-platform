#!/usr/bin/env bash
# Creates or updates the `plan-mcp` public OAuth client (MCP clients such as claude.ai) in a RUNNING Keycloak realm.
# The realm import only runs on an empty Keycloak, so an existing deployment gets new clients through this script.
# Idempotent: the client definition is read from realm-prod.json and applied with kcadm inside the container.
#
#   PLAN_ENV_FILE=/etc/plan/.env.production infrastructure/keycloak/ensure-mcp-client.sh
#
# Env: PLAN_ENV_FILE (KEYCLOAK_ADMIN_USER / KEYCLOAK_ADMIN_PASSWORD), KC_CONTAINER (default plan-prod-keycloak-1),
#      KC_REALM (default plan).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ENV_FILE=${PLAN_ENV_FILE:?set PLAN_ENV_FILE to the deployment env file}
KC_CONTAINER=${KC_CONTAINER:-plan-prod-keycloak-1}
KC_REALM=${KC_REALM:-plan}

env_get() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }
ADMIN_USER=$(env_get KEYCLOAK_ADMIN_USER)
ADMIN_PASSWORD=$(env_get KEYCLOAK_ADMIN_PASSWORD)
[ -n "$ADMIN_USER" ] && [ -n "$ADMIN_PASSWORD" ] || { echo "admin credentials missing in $ENV_FILE" >&2; exit 1; }

CLIENT_JSON=$(python3 - "$HERE/realm-prod.json" <<'PY'
import json, sys
realm = json.load(open(sys.argv[1], encoding='utf-8'))
client = next(c for c in realm['clients'] if c['clientId'] == 'plan-mcp')
print(json.dumps(client))
PY
)

kc() { docker exec -i "$KC_CONTAINER" /opt/keycloak/bin/kcadm.sh "$@"; }
docker exec -i -e KC_PW="$ADMIN_PASSWORD" "$KC_CONTAINER" sh -c \
  '/opt/keycloak/bin/kcadm.sh config credentials --server http://localhost:8080 --realm master --user "$1" --password "$KC_PW"' \
  _ "$ADMIN_USER" >/dev/null

ID=$(kc get clients -r "$KC_REALM" -q clientId=plan-mcp --fields id --format csv --noquotes | head -n1)
if [ -z "$ID" ]; then
  echo "$CLIENT_JSON" | kc create clients -r "$KC_REALM" -f - >/dev/null
  echo "plan-mcp: created"
else
  # Protocol mappers are not replaced by an update: drop them from the payload and ensure the audience mapper separately.
  echo "$CLIENT_JSON" | python3 -c 'import json,sys; c=json.load(sys.stdin); c.pop("protocolMappers",None); print(json.dumps(c))' |
    kc update "clients/$ID" -r "$KC_REALM" -f - >/dev/null
  if ! kc get "clients/$ID/protocol-mappers/models" -r "$KC_REALM" | grep -q '"plan-api-audience"'; then
    echo "$CLIENT_JSON" | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin)["protocolMappers"][0]))' |
      kc create "clients/$ID/protocol-mappers/models" -r "$KC_REALM" -f - >/dev/null
  fi
  echo "plan-mcp: updated"
fi
