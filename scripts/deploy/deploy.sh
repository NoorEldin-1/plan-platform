#!/usr/bin/env bash
# Deploys image tag <tag> of PLAN with docker-compose.prod.yml (task 4.10, spec p.18 "Deployment").
#
#   PLAN_ENV_FILE=/etc/plan/.env.production PLAN_APP_ENV_FILE=/etc/plan/app.env scripts/deploy/deploy.sh <tag>
#
# Order (each step stops the deploy on failure):
#   1. validate both env files (no placeholders, no dev values, no test doubles, no infrastructure secret in the
#      application file) and the compose file
#   2. make sure the images of <tag> exist (pull otherwise)
#   3. start the data services
#   4. pre-deploy BACKUP (task 4.11: the `backup` service) when a previous deployment exists. Mandatory.
#   5. db-bootstrap (superuser: roles, extensions incl. pgvector), then migrate (plan_migrator): check-migrations
#      refuses a database that is ahead of the image, a failed migration, or a pending CONTRACT (backward-incompatible)
#      migration unless the operator opted in (PLAN_ALLOW_CONTRACT_MIGRATION=true), then `prisma migrate deploy`
#   6. restart ClamAV first when it is unhealthy (bounded wait), then start everything, wait for every healthcheck
#   7. smoke.sh; only then are the tags recorded (current -> previous = rollback target)
#   8. a failed health wait or failed smoke tests -> automatic image rollback to the previous good tag
#      (PLAN_AUTO_ROLLBACK=false disables it), exit 1. The recorded tags are left untouched.
#
# Image rollback never reverts the schema. Migrations are expand/contract (docs/deployment.md "Migration safety"): the
# previous image keeps working on the new schema. A contract migration breaks that promise, so opting in to one also
# disables the automatic rollback for that deploy; recovery is then the pre-deploy backup of step 4.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/deploy/lib.sh
. "$HERE/lib.sh"

TAG=${1:-}
[ -n "$TAG" ] || die "usage: deploy.sh <image-tag>"
[[ $TAG =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid image tag: $TAG"
export PLAN_IMAGE_TAG=$TAG

validate_env_file
compose config -q || die "docker-compose.prod.yml does not validate with these env files"
ensure_images "$TAG"

previous=$(state_get current_tag)
log "deploying $TAG (currently deployed: ${previous:-nothing}, proxy mode: $(proxy_mode))"

auto_rollback=${PLAN_AUTO_ROLLBACK:-true}
allow_contract=${PLAN_ALLOW_CONTRACT_MIGRATION:-$(env_get PLAN_ALLOW_CONTRACT_MIGRATION)}
if [ "$allow_contract" = true ]; then
  log "WARNING: PLAN_ALLOW_CONTRACT_MIGRATION=true: backward-incompatible migrations may run. The previous image may"
  log "WARNING: not work on the new schema, so the automatic image rollback is DISABLED for this deploy. Recovery is"
  log "WARNING: the pre-deploy backup (infrastructure/backup/restore.sh) plus the previous image."
  auto_rollback=false
fi

log "starting data services"
ensure_data_services recreate || die "data services did not become healthy"

if [ -z "$previous" ]; then
  log "first deployment: nothing to back up yet"
else
  [ -x "$PLAN_ROOT/infrastructure/backup/backup.sh" ] ||
    die "infrastructure/backup/backup.sh is missing: the pre-deploy backup is mandatory"
  log "pre-deploy backup"
  compose --profile backup run --rm --build backup || die "pre-deploy backup failed; nothing was changed"
fi

log "database bootstrap (roles, extensions)"
compose run --rm db-bootstrap || die "database bootstrap failed"
log "migrations"
compose run --rm -e "PLAN_ALLOW_CONTRACT_MIGRATION=${allow_contract:-false}" migrate ||
  die "migrations failed or were refused for $TAG (see check-migrations above); the running release is unchanged"
log "object storage bucket"
compose run --rm seaweedfs-init || die "bucket initialisation failed"
state_set attempted_tag "$TAG"

# Steps 6-8. Any failure from here on puts the previous good images back (when allowed) and keeps the recorded tags.
failed() {
  log "deploy of $TAG FAILED: $*"
  if [ -n "$previous" ] && [ "$previous" != "$TAG" ] && [ "$auto_rollback" != false ]; then
    log "automatic rollback to the previous good tag $previous"
    PLAN_ROLLBACK_ALLOW_SAME=1 "$HERE/rollback.sh" "$previous" || log "ROLLBACK FAILED: manual intervention required"
  elif [ -n "$previous" ] && [ "$previous" != "$TAG" ]; then
    log "automatic rollback disabled: run scripts/deploy/rollback.sh $previous (or restore the pre-deploy backup)"
  fi
  exit 1
}

ensure_clamav
log "starting the stack"
compose up -d --wait --wait-timeout "${PLAN_WAIT_TIMEOUT:-600}" --remove-orphans ||
  failed "the stack did not become healthy"

# The nginx image rarely changes, so `up` keeps the container and its config rendered at start: re-render the repo's
# templates for this release and reload (tested first; a reload keeps open connections).
log "edge config (nginx templates)"
compose exec -T nginx sh -c \
  '/docker-entrypoint.d/20-envsubst-on-templates.sh >/dev/null && nginx -t -q && nginx -s reload' ||
  failed "nginx config of $TAG is invalid"

SMOKE_EXPECT_VERSION="$TAG" "$HERE/smoke.sh" || failed "smoke tests failed (or the API does not report $TAG)"

if [ -n "$previous" ] && [ "$previous" != "$TAG" ]; then state_set previous_tag "$previous"; fi
state_set current_tag "$TAG"
log "deployed $TAG"
