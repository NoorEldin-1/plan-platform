#!/usr/bin/env bash
# Tests of sync-disabled-logins.sh against a throw-away PostgreSQL container (CI job `monitoring`). Needs docker.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
NAME=plan-sync-test-$$
trap 'docker rm -f "$NAME" >/dev/null 2>&1' EXIT
fail=0
expect() { # <name> <wanted> <got>
  if [ "$2" = "$3" ]; then echo "ok   - $1"; else
    echo "FAIL - $1: wanted '$2', got '$3'"
    fail=1
  fi
}
sql() { docker exec -i "$NAME" psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -d "$1" -c "$2"; }
sync() { SYNC_POSTGRES=$NAME SYNC_ISSUER=https://id.test/realms/plan SYNC_MAX_NEW=2 bash "$HERE/sync-disabled-logins.sh" "$@" 2>&1; }
off() { sql plan "SELECT string_agg(email, ',' ORDER BY email) FROM users WHERE disabled_at IS NOT NULL"; }

docker run -d --name "$NAME" --network none -e POSTGRES_HOST_AUTH_METHOD=trust "${POSTGRES_IMAGE:-postgres:16-alpine@sha256:38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6}" >/dev/null || exit 1
for _ in $(seq 60); do
  # the first start answers on the socket before the image restarts it: ask over TCP
  docker exec "$NAME" pg_isready -q -h 127.0.0.1 -U postgres && break
  sleep 1
done
sql postgres 'CREATE DATABASE keycloak' && sql postgres 'CREATE DATABASE plan' || exit 1
sql keycloak "
  CREATE TABLE realm (id text, name text);
  CREATE TABLE user_entity (id text, realm_id text, enabled boolean, service_account_client_link text);
  INSERT INTO realm VALUES ('r1', 'plan'), ('r2', 'master');"
sql plan "
  CREATE TABLE users (id uuid DEFAULT gen_random_uuid(), oidc_issuer text, oidc_subject text, email text, disabled_at timestamptz);
  INSERT INTO users (oidc_issuer, oidc_subject, email) VALUES
    ('https://id.test/realms/plan', 's-a', 'a'), ('https://id.test/realms/plan', 's-b', 'b'),
    ('https://id.test/realms/plan', 's-c', 'c'), ('https://other.test', 's-x', 'other');
  INSERT INTO users (id, oidc_issuer, oidc_subject, email) VALUES
    ('11111111-1111-4111-8111-111111111111', 'https://id.test/realms/plan', '11111111-1111-4111-8111-111111111111', 'invited');"

sync >/dev/null
expect "an empty list of logins is a fault" 1 $?
expect "and changes nothing" "" "$(off)"

sql keycloak "INSERT INTO user_entity VALUES ('s-a', 'r1', true), ('s-b', 'r1', false), ('s-c', 'r1', true), ('m', 'r2', false)"
expect "a dry run counts" "dry run: 1 to disable, 0 to enable" "$(sync --dry-run)"
expect "and changes nothing" "" "$(off)"
expect "a disabled login" "done: 1 disabled, 0 enabled" "$(sync)"
expect "only that person; other issuers and people who never signed in are left alone" "b" "$(off)"
expect "a second run has nothing to do" "done: 0 disabled, 0 enabled" "$(sync)"

sql keycloak "UPDATE user_entity SET enabled = true WHERE id = 's-b'; DELETE FROM user_entity WHERE id = 's-c'"
expect "a deleted login counts as disabled, an enabled one comes back" "done: 1 disabled, 1 enabled" "$(sync)"
expect "state" "c" "$(off)"

sql plan "UPDATE users SET disabled_at = NULL"
sql keycloak "UPDATE user_entity SET enabled = false; INSERT INTO user_entity VALUES ('s-c', 'r1', false)"
sync >/dev/null
expect "too many at once is refused" 1 $?
expect "and changes nothing" "" "$(off)"
exit $fail
