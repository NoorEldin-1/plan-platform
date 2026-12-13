#!/usr/bin/env bash
# Deploys image tag <tag> of PLAN with docker-compose.prod.yml (task 4.10, spec p.18 "Deployment").
#
#   PLAN_ENV_FILE=/etc/plan/.env.production scripts/deploy/deploy.sh <tag>
#
# Order (each step stops the deploy on failure):
#   1. validate the env file (no placeholders, no dev values, no test doubles) and the compose file
#   2. make sure the images of <tag> exist (pull otherwise)
#   3. start the data services
#   4. pre-deploy BACKUP (task 4.11 contract: the `backup` service) when a previous deployment exists
#   5. db-bootstrap (superuser: roles, extensions incl. pgvector), then migrate (plan_migrator): check-migrations
#      refuses a database that is ahead of the image or has a failed migration, then `prisma migrate deploy`
#   6. start everything, wait for every healthcheck
#   7. record the tags (previous -> rollback target), run smoke.sh
#   8. smoke failure -> automatic image rollback to the previous tag (PLAN_AUTO_ROLLBACK=false disables it), exit 1
#
# Image rollback never reverts the schema. Migrations are expand/contract (the previous image keeps working on the new
# schema); an irreversible schema change is recovered with the backup taken in step 4 (infrastructure/backup).
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/deploy/lib.sh
. "$HERE/lib.sh"

TAG=${1:-}
[ -n "$TAG" ] || die "usage: deploy.sh <image-tag>"
[[ $TAG =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid image tag: $TAG"
export PLAN_IMAGE_TAG=$TAG

validate_env_file
compose config -q || die "docker-compose.prod.yml does not validate with this env file"
ensure_images "$TAG"

previous=$(state_get current_tag)
log "deploying $TAG (currently deployed: ${previous:-nothing})"

log "starting data services"
compose up -d --wait --wait-timeout "${PLAN_WAIT_TIMEOUT:-600}" postgres valkey seaweedfs ||
  die "data services did not become healthy"

skip_backup=${PLAN_SKIP_PREDEPLOY_BACKUP:-$(env_get PLAN_SKIP_PREDEPLOY_BACKUP)}
if [ -z "$previous" ]; then
  log "first deployment: nothing to back up yet"
elif [ "$skip_backup" = true ]; then
  log "WARNING: pre-deploy backup skipped (PLAN_SKIP_PREDEPLOY_BACKUP=true)"
else
  [ -x "$PLAN_ROOT/infrastructure/backup/backup.sh" ] ||
    die "infrastructure/backup/backup.sh is missing: the pre-deploy backup is mandatory"
  log "pre-deploy backup"
  compose --profile backup run --rm --build backup || die "pre-deploy backup failed; nothing was changed"
fi

log "database bootstrap (roles, extensions)"
compose run --rm db-bootstrap || die "database bootstrap failed"
log "migrations"
compose run --rm migrate || die "migrations failed or the database is not compatible with $TAG"
log "object storage bucket"
compose run --rm seaweedfs-init || die "bucket initialisation failed"

log "starting the stack"
compose up -d --wait --wait-timeout "${PLAN_WAIT_TIMEOUT:-600}" --remove-orphans ||
  die "the stack did not become healthy"

if [ -n "$previous" ] && [ "$previous" != "$TAG" ]; then state_set previous_tag "$previous"; fi
state_set current_tag "$TAG"

if "$HERE/smoke.sh"; then
  log "deployed $TAG"
  exit 0
fi
log "smoke tests FAILED for $TAG"
if [ -n "$previous" ] && [ "$previous" != "$TAG" ] && [ "${PLAN_AUTO_ROLLBACK:-true}" != false ]; then
  log "rolling back to $previous"
  "$HERE/rollback.sh" "$previous" || log "ROLLBACK FAILED: manual intervention required"
fi
exit 1
