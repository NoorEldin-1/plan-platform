#!/usr/bin/env bash
# Long-running backup service, for a platform without a host scheduler: one backup a day after BACKUP_DAILY_AT (UTC,
# HHMM, default 0200; a missed one runs at the next start), plus one for every request-<id> file in BACKUP_REQUEST_DIR
# (left by the release service before it migrates), answered with result-<id> = ok | failed.
# BACKUP_ENCRYPTION_KEY (the key itself) is written to a private file when BACKUP_ENCRYPTION_KEY_FILE is not set.
set -euo pipefail
umask 077
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
: "${BACKUP_REQUEST_DIR:?BACKUP_REQUEST_DIR is required}"
DAILY_AT=${BACKUP_DAILY_AT:-0200}
[[ $DAILY_AT =~ ^([01][0-9]|2[0-3])[0-5][0-9]$ ]] || { echo "BACKUP_DAILY_AT must be HHMM" >&2; exit 1; }

if [ -z "${BACKUP_ENCRYPTION_KEY_FILE:-}" ]; then
  : "${BACKUP_ENCRYPTION_KEY:?BACKUP_ENCRYPTION_KEY or BACKUP_ENCRYPTION_KEY_FILE is required}"
  BACKUP_ENCRYPTION_KEY_FILE=$(mktemp)
  printf '%s\n' "$BACKUP_ENCRYPTION_KEY" >"$BACKUP_ENCRYPTION_KEY_FILE"
  export BACKUP_ENCRYPTION_KEY_FILE
fi
unset BACKUP_ENCRYPTION_KEY

mkdir -p "$BACKUP_REQUEST_DIR"
chmod 1777 "$BACKUP_REQUEST_DIR" # the release service writes here as another user
trap 'exit 0' TERM INT

retry_after=0
while :; do
  for request in "$BACKUP_REQUEST_DIR"/request-*; do
    [ -e "$request" ] || continue
    id=${request##*/request-}
    # Claimed by renaming, so two runners during a rollout never take the same request.
    mv "$request" "$BACKUP_REQUEST_DIR/taken-$id" 2>/dev/null || continue
    if "$HERE/backup.sh"; then answer=ok; else answer=failed; fi
    (umask 022 && printf '%s\n' "$answer" >"$BACKUP_REQUEST_DIR/.$id" && mv "$BACKUP_REQUEST_DIR/.$id" "$BACKUP_REQUEST_DIR/result-$id")
    rm -f "$BACKUP_REQUEST_DIR/taken-$id"
  done
  today=$(date -u +%Y%m%d)
  if [ "$(date -u +%H%M)" \> "$DAILY_AT" ] && [ "$(cat "$BACKUP_REQUEST_DIR/last-daily" 2>/dev/null || true)" != "$today" ] &&
    [ "$(date +%s)" -ge "$retry_after" ]; then
    if "$HERE/backup.sh"; then
      printf '%s\n' "$today" >"$BACKUP_REQUEST_DIR/last-daily"
      find "$BACKUP_REQUEST_DIR" -maxdepth 1 -name 'result-*' -mtime +1 -delete
    else
      retry_after=$(($(date +%s) + 1800))
    fi
  fi
  if [ "${BACKUP_SERVE_ONCE:-}" = 1 ]; then break; fi
  sleep 2 &
  wait $! || true
done
