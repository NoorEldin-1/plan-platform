#!/usr/bin/env bash
# Fetches the encrypted backup sets of Plane from the production host. Runs on ANOTHER host, which only reads: the
# production side allows one rsync folder, read-only, for this key (README.md), and nothing there can reach the copies.
#
# Environment (/etc/plan-offsite/config, mode 0600):
#   OFFSITE_SOURCE     rsync source, "user@host:" (the forced command on the other side fixes the folder)
#   OFFSITE_DEST       folder of the copies
#   OFFSITE_SSH        ssh command with its key and known_hosts file (not used for a local source)
#   OFFSITE_KEEP_DAYS  default 30; the newest OFFSITE_KEEP_MIN sets (default 7) always stay
# A set is fetched under a temporary name and gets its real one only when every checksum matches. Nothing is ever
# deleted because it is gone at the source.
set -euo pipefail
umask 077
: "${OFFSITE_SOURCE:?}" "${OFFSITE_DEST:?}"
KEEP_DAYS=${OFFSITE_KEEP_DAYS:-30}
KEEP_MIN=${OFFSITE_KEEP_MIN:-7}
[[ $KEEP_DAYS =~ ^[1-9][0-9]*$ && $KEEP_MIN =~ ^[1-9][0-9]*$ ]] || {
  echo "OFFSITE_KEEP_DAYS and OFFSITE_KEEP_MIN must be whole numbers >= 1" >&2
  exit 1
}
[ -z "${OFFSITE_SSH:-}" ] || export RSYNC_RSH=$OFFSITE_SSH
SET_RE='^[0-9]{8}T[0-9]{6}Z$'
mkdir -p "$OFFSITE_DEST"
exec 9>"$OFFSITE_DEST/.lock"
flock -n 9 || {
  echo "another run is active"
  exit 0
}

cutoff=$(date -u -d "-$KEEP_DAYS days" +%Y%m%dT%H%M%SZ)
listing=$(rsync --list-only "$OFFSITE_SOURCE/")
mapfile -t remote < <(awk '/^d/ { print $NF }' <<<"$listing" | grep -E "$SET_RE" | sort || true)
[ "${#remote[@]}" -gt 0 ] || {
  echo "the source lists no backup set" >&2
  exit 1
}
newest=${remote[-1]}
failed=0
for name in "${remote[@]}"; do
  [ ! -e "$OFFSITE_DEST/$name" ] || continue
  # Would be removed again below.
  if [[ $name < $cutoff && $name != "$newest" ]]; then continue; fi
  tmp="$OFFSITE_DEST/.$name.partial"
  if rsync -rt --chmod=D700,F600 "$OFFSITE_SOURCE/$name/" "$tmp/" && (cd "$tmp" && sha256sum --check --quiet --strict SHA256SUMS); then
    mv "$tmp" "$OFFSITE_DEST/$name"
    echo "fetched $name"
  else
    rm -rf "$tmp"
    echo "$name: not fetched, or its checksums do not match" >&2
    failed=1
  fi
done

mapfile -t have < <(find "$OFFSITE_DEST" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | grep -E "$SET_RE" | sort -r || true)
for name in "${have[@]:$KEEP_MIN}"; do
  if [[ $name < $cutoff ]]; then
    rm -rf "${OFFSITE_DEST:?}/$name"
    echo "removed $name (older than $KEEP_DAYS days)"
  fi
done
exit "$failed"
