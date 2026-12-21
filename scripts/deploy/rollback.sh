#!/usr/bin/env bash
# Image rollback (task 4.10, spec p.18): puts the api, worker and web containers back on an earlier image tag.
#
#   PLAN_ENV_FILE=/etc/plan/.env.production PLAN_APP_ENV_FILE=/etc/plan/app.env scripts/deploy/rollback.sh [<tag>]   # default: the recorded previous tag
#
# The schema is NOT rolled back and no migration runs: migrations are expand/contract, so the previous image works on
# the current schema. A release with an irreversible schema change is recovered from the pre-deploy backup instead
# (infrastructure/backup/restore.sh, task 4.11). Runs smoke.sh against the rolled-back stack.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=scripts/deploy/lib.sh
. "$HERE/lib.sh"

validate_env_file
current=$(state_get current_tag)
TARGET=${1:-$(state_get previous_tag)}
[ -n "$TARGET" ] || die "no rollback target: pass a tag or deploy at least twice"
[[ $TARGET =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die "invalid image tag: $TARGET"
# deploy.sh passes PLAN_ROLLBACK_ALLOW_SAME=1 when a deploy failed before recording its tag: the recorded current tag
# is then still the good one, but the containers may already run the failed release.
if [ "$TARGET" = "$current" ] && [ "${PLAN_ROLLBACK_ALLOW_SAME:-}" != 1 ]; then
  die "$TARGET is already the deployed tag"
fi
export PLAN_IMAGE_TAG=$TARGET

log "rolling back ${current:-?} -> $TARGET (images only, schema unchanged)"
ensure_images "$TARGET"
# The data services may have been restarted by the failed deploy; the apps need them (S3 included) healthy. A failure
# here must not stop the rollback: the previous release is still started below.
ensure_data_services keep || log "WARNING: data services are not all healthy; continuing the rollback anyway"
ensure_clamav
start_apps "$TARGET"
"$HERE/smoke.sh" || die "smoke tests failed after the rollback to $TARGET"
if [ "$TARGET" != "$current" ]; then
  state_set current_tag "$TARGET"
  if [ -n "$current" ]; then state_set previous_tag "$current"; fi
fi
log "rolled back to $TARGET"
