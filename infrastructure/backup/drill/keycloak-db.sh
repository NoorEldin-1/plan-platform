#!/bin/sh
# Recovery drill only: creates Keycloak's own database (and role) on the stack's PostgreSQL, idempotently, so the
# identity state lives in PostgreSQL as in production and can be backed up with pg_dump. DEV-ONLY password.
set -eu
psql -v ON_ERROR_STOP=1 <<'SQL'
SELECT 'CREATE ROLE keycloak LOGIN PASSWORD ''keycloak_dev'''
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'keycloak') \gexec
SELECT 'CREATE DATABASE keycloak OWNER keycloak'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'keycloak') \gexec
SQL
echo "keycloak database ready"
