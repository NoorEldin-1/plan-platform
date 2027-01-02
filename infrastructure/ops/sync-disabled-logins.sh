#!/usr/bin/env bash
# Tells Plane which logins are disabled (or deleted) at the identity provider, so that personal access tokens, which
# never pass the identity provider, stop working too. Sets and clears users.disabled_at; nothing else is written.
# Run every 5 minutes by plan-sync-logins.timer. Both databases are in one PostgreSQL container. Prints counts only.
#
#   sync-disabled-logins.sh [--dry-run]
#
# Env (from /etc/plan-sync-logins/config): SYNC_POSTGRES (start of the container's name), SYNC_ISSUER (issuer address
# of the realm), SYNC_REALM (default plan), SYNC_KEYCLOAK_DB (default keycloak), SYNC_PLAN_DB (default plan),
# SYNC_MAX_NEW (default 3): more than this many at once looks like a mistake and changes nothing.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
: "${SYNC_POSTGRES:?}" "${SYNC_ISSUER:?}"
MAX_NEW=${SYNC_MAX_NEW:-3}
[[ $MAX_NEW =~ ^[0-9]+$ ]] || { echo "SYNC_MAX_NEW must be a number" >&2; exit 2; }
DRY=false
[ "${1:-}" = "--dry-run" ] && DRY=true

PG=$(docker ps -q --filter "name=^${SYNC_POSTGRES}" | head -n1)
[ -n "$PG" ] || { echo "the database container is not running" >&2; exit 1; }
# psql <database> [arguments]: the superuser of the image, over the container's own socket
db() {
  # shellcheck disable=SC2016
  docker exec -i "$PG" sh -c 'd=$1; shift; exec psql -X -q -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-postgres}" -d "$d" "$@"' _ "$@"
}

LOGINS=$(db "${SYNC_KEYCLOAK_DB:-keycloak}" -At -v realm="${SYNC_REALM:-plan}" -f - <<'SQL'
SELECT u.id || ',' || CASE WHEN u.enabled THEN 't' ELSE 'f' END
  FROM user_entity u JOIN realm r ON r.id = u.realm_id
 WHERE r.name = :'realm' AND u.service_account_client_link IS NULL;
SQL
)
# An empty or odd answer is a fault, never "everybody is gone".
[ -n "$LOGINS" ] || { echo "the identity provider lists no logins: nothing changed" >&2; exit 1; }
if grep -qvE '^[0-9A-Za-z:_-]+,[tf]$' <<<"$LOGINS"; then
  echo "unexpected answer from the identity provider's database: nothing changed" >&2
  exit 1
fi

OUT=$({
  echo 'CREATE TEMP TABLE logins (subject text PRIMARY KEY, enabled boolean NOT NULL);'
  echo 'COPY logins FROM STDIN (FORMAT csv);'
  printf '%s\n\\.\n' "$LOGINS"
  cat "$HERE/sync-disabled-logins.sql"
} | db "${SYNC_PLAN_DB:-plan}" -v issuer="$SYNC_ISSUER" -v max_new="$MAX_NEW" -v dry_run="$DRY" -f -)
echo "$OUT"
case $OUT in
  done:* | "dry run:"*) ;;
  *) exit 1 ;;
esac
