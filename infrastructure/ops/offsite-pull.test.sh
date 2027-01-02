#!/usr/bin/env bash
# Tests of plan-offsite-pull.sh against a local folder (CI job `monitoring`). Needs rsync.
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
fail=0
expect() { # <name> <command...>
  local name=$1
  shift
  if "$@"; then echo "ok   - $name"; else
    echo "FAIL - $name"
    fail=1
  fi
}
# shellcheck disable=SC2329
refuse() { ! "$@"; }
set_name() { date -u -d "-$1 days" +%Y%m%dT%H%M%SZ; }
make_set() {
  mkdir -p "$T/src/$1" && echo "data $1" >"$T/src/$1/db.dump.age"
  (cd "$T/src/$1" && sha256sum -- * >SHA256SUMS)
}
# shellcheck disable=SC2329
pull() { OFFSITE_SOURCE="$T/src" OFFSITE_DEST="$T/dst" OFFSITE_KEEP_MIN=2 bash "$HERE/plan-offsite-pull.sh" >"$T/out" 2>&1; }

old=$(set_name 40) mid=$(set_name 5) new=$(set_name 0) bad=$(set_name 1)
for n in "$old" "$mid" "$new" "$bad"; do make_set "$n"; done
echo tampered >"$T/src/$bad/db.dump.age"
mkdir -p "$T/src/.$new.partial" "$T/src/other"
expect "a damaged set makes the run fail" refuse pull
expect "good sets are fetched" test -f "$T/dst/$mid/SHA256SUMS" -a -f "$T/dst/$new/SHA256SUMS"
expect "the damaged one is not kept" refuse test -e "$T/dst/$bad"
expect "no temporary folder stays" test -z "$(find "$T/dst" -name '*.partial')"
expect "a set past the retention is not fetched" refuse test -e "$T/dst/$old"
expect "other folders are left alone" refuse test -e "$T/dst/other"
rm -rf "$T/src/$bad" "$T/src/$mid"
expect "a later run succeeds" pull
expect "a set that is gone at the source stays" test -d "$T/dst/$mid"
mkdir -p "$T/dst/$old" "$T/dst/$(set_name 50)"
expect "retention run" pull
expect "sets older than the retention go" refuse test -e "$T/dst/$old"
rm -rf "$T/dst"/2* && mkdir -p "$T/dst/$old" && rm -rf "$T/src/$new" && make_set "$(set_name 35)"
expect "only old sets" pull
expect "the newest ones always stay" test -d "$T/dst/$old"
rm -rf "$T/src"/2*
expect "an empty source is an error" refuse pull
exit "$fail"
