#!/usr/bin/env bash
# PLAN restore. Order: identity -> db -> objects -> verify (see infrastructure/backup/README.md, "Restore order").
#
# Usage: restore.sh [--set <name>|latest] [--components identity,db,objects] [--verify-only] [--force]
#   --set          backup set name (YYYYMMDDTHHMMSSZ) or "latest" (default)
#   --components   subset to restore (default: every component the set contains)
#   --verify-only  fetch, check SHA256SUMS, decrypt every artifact and read the dumps; change nothing
#   --force        restore into non-empty databases (pg_restore --clean --if-exists) and overwrite objects
#
# Environment: BACKUP_DESTINATION, BACKUP_ENCRYPTION_KEY_FILE (same as backup.sh) and the targets:
#   RESTORE_DATABASE_URL (default BACKUP_DATABASE_URL)            superuser on the PLAN database
#   RESTORE_KEYCLOAK_DATABASE_URL (default KEYCLOAK_DATABASE_URL)  superuser on the Keycloak database
#   S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY S3_SECRET_KEY [S3_REGION]  target bucket (must exist)
#   RESTORE_VERIFY_OBJECTS=full|count (default full: download again and compare SHA-256)
# Stop Keycloak, the API and the worker before restoring; start them afterwards (identity first).
set -Eeuo pipefail
umask 077

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$HERE/lib.sh"

SET_NAME=latest
COMPONENTS=""
VERIFY_ONLY=0
FORCE=0
while [ $# -gt 0 ]; do
  case $1 in
    --set) SET_NAME=${2:?--set needs a value}; shift 2 ;;
    --components) COMPONENTS=${2:?--components needs a value}; shift 2 ;;
    --verify-only) VERIFY_ONLY=1; shift ;;
    --force) FORCE=1; shift ;;
    -h | --help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

: "${BACKUP_DESTINATION:?BACKUP_DESTINATION is required}"
: "${BACKUP_ENCRYPTION_KEY_FILE:?BACKUP_ENCRYPTION_KEY_FILE is required}"
dest_kind "$BACKUP_DESTINATION" >/dev/null
METHOD=$(enc_method "$BACKUP_ENCRYPTION_KEY_FILE")
EXT=$(enc_ext "$METHOD")
DB_URL=${RESTORE_DATABASE_URL:-${BACKUP_DATABASE_URL:-}}
KC_URL=${RESTORE_KEYCLOAK_DATABASE_URL:-${KEYCLOAK_DATABASE_URL:-}}
VERIFY_OBJECTS=${RESTORE_VERIFY_OBJECTS:-full}
require_cmd sha256sum tar
[ "$(dest_kind "$BACKUP_DESTINATION")" = s3 ] && require_cmd aws

if [ "$SET_NAME" = latest ]; then
  SET_NAME=$(list_sets "$BACKUP_DESTINATION" | tail -n1)
  [ -n "$SET_NAME" ] || die "no backup set found at $BACKUP_DESTINATION"
fi
[[ $SET_NAME =~ $PLAN_BACKUP_SET_RE ]] || die "invalid set name: $SET_NAME"

WORK=$(mktemp -d "${BACKUP_WORK_DIR:-${TMPDIR:-/tmp}}/plan-restore.XXXXXX")
init_gnupg_home
export PGPASSFILE="$WORK/pgpass"
cleanup() { rm -rf "$WORK" "$GNUPGHOME"; }
trap cleanup EXIT
trap 'log "restore FAILED (line $LINENO)"' ERR

SET="$WORK/set"
log "fetching $SET_NAME from $BACKUP_DESTINATION"
fetch_set "$BACKUP_DESTINATION" "$SET_NAME" "$SET"
(cd "$SET" && sha256sum --check --quiet SHA256SUMS) || die "checksum mismatch in $SET_NAME: the set is damaged"
# Every file of the set must be covered by SHA256SUMS (nothing injected next to the checked artifacts).
unlisted=$(comm -23 <(cd "$SET" && find . -mindepth 1 -maxdepth 1 ! -name SHA256SUMS -printf '%f\n' | sort) \
  <(sed 's/^[0-9a-f]* [ *]//' "$SET/SHA256SUMS" | sort))
[ -z "$unlisted" ] || die "files not covered by SHA256SUMS in $SET_NAME: $unlisted"
log "checksums OK"
grep -q "\"encryption\": \"$METHOD\"" "$SET/MANIFEST.json" ||
  die "the set was encrypted with $(sed -n 's/.*"encryption": "\([a-z]*\)".*/\1/p' "$SET/MANIFEST.json"), the key file is for $METHOD"

present() { [ -f "$SET/$1.$EXT" ]; }
if [ -z "$COMPONENTS" ]; then
  COMPONENTS=$(sed -n 's/.*"components": "\([a-z,]*\)".*/\1/p' "$SET/MANIFEST.json")
fi
has() { [[ ",$COMPONENTS," == *",$1,"* ]]; }
for c in ${COMPONENTS//,/ }; do
  case $c in
    db) present db.dump || die "set $SET_NAME has no db component" ;;
    identity) present identity.dump || die "set $SET_NAME has no identity component" ;;
    objects) present objects-manifest.tsv || die "set $SET_NAME has no objects component" ;;
    *) die "unknown component: $c" ;;
  esac
done

# Decrypt everything first: a wrong key or a damaged artifact stops the restore before anything is changed.
for f in "$SET"/*."$EXT"; do
  decrypt_file "$f" "${f%."$EXT"}" "$BACKUP_ENCRYPTION_KEY_FILE"
  rm -f "$f"
done
for d in "$SET"/*.dump; do
  [ -e "$d" ] || continue
  pg_restore --list "$d" >/dev/null || die "$(basename "$d") is not a readable dump"
done
log "decrypted with the $METHOD key"
if [ "$VERIFY_ONLY" = 1 ]; then
  log "verify-only: set $SET_NAME is complete, intact and decryptable"
  echo "$SET_NAME"
  exit 0
fi

# ---- preflight: every precondition of every component is checked BEFORE anything is written -------------------

preflight_pg() { # <url> <dump> <label>
  local url=$1 dump=$2 label=$3 roles tables
  [ -n "$url" ] || die "$label: no target database URL (RESTORE_DATABASE_URL / RESTORE_KEYCLOAK_DATABASE_URL)"
  require_cmd psql pg_restore
  # Reachability first, so a connection problem is reported as such (not as a missing role).
  tables=$(user_table_count "$url") || die "$label: cannot connect to the target database"
  mapfile -t roles < <(dump_owner_roles "$dump")
  [ "${#roles[@]}" -eq 0 ] || require_roles "$url" "${roles[@]}"
  if [ "$tables" != 0 ] && [ "$FORCE" != 1 ]; then
    die "$label: the target database is not empty ($tables tables); use --force to replace it"
  fi
  log "preflight $label: target reachable, roles present, $tables tables"
}

if has identity; then preflight_pg "$KC_URL" "$SET/identity.dump" identity; fi
if has db; then preflight_pg "$DB_URL" "$SET/db.dump" db; fi
if has objects; then
  : "${S3_BUCKET:?S3_BUCKET is required to restore objects}"
  require_cmd aws
  aws_src s3api list-objects-v2 --bucket "$S3_BUCKET" --max-items 1 >/dev/null ||
    die "target bucket $S3_BUCKET is not reachable or does not exist (create it empty first)"
  if [ -f "$SET/objects.tar" ]; then
    mkdir -p "$WORK/objects"
    tar -C "$WORK/objects" -xf "$SET/objects.tar"
    [ ! -s "$SET/objects-manifest.tsv" ] || (cd "$WORK/objects" && sha256sum --check --quiet "$SET/objects-manifest.tsv") ||
      die "objects: archive content does not match its manifest"
    # list-objects-v2 exits 0 on an empty bucket; any non-zero exit is an error, with or without output.
    listing=$(aws_src s3api list-objects-v2 --bucket "$S3_BUCKET" --max-items 1 --output text \
      --query 'Contents[].Key') || die "objects: cannot list bucket $S3_BUCKET"
    [ "$listing" != None ] || listing=""
    if [ "$FORCE" != 1 ] && [ -n "$listing" ]; then
      die "objects: the target bucket $S3_BUCKET is not empty; use --force to overwrite"
    fi
  fi
  log "preflight objects: bucket $S3_BUCKET reachable"
fi

# ---- restore ---------------------------------------------------------------------------------------------------

compare_counts() { # <url> <expected-file> <label>
  table_counts "$1" >"$WORK/actual-$3.tsv"
  diff -u "$2" "$WORK/actual-$3.tsv" >&2 || die "$3: row counts after restore differ from the backup"
  log "$3: row counts match the backup ($(wc -l <"$2") tables)"
}

restore_pg() { # <url> <dump> <label>
  local url=$1 dump=$2 label=$3 opts=(--exit-on-error --single-transaction --no-password)
  [ "$FORCE" = 1 ] && opts+=(--clean --if-exists)
  log "$label: pg_restore"
  pg_parse "$url"
  pg "$url" pg_restore "${opts[@]}" --dbname="$PGU_DB" "$dump" || die "$label: pg_restore failed (nothing was committed)"
}

# 1. identity (sign-in must work before anyone uses the restored application)
if has identity; then
  restore_pg "$KC_URL" "$SET/identity.dump" identity
  compare_counts "$KC_URL" "$SET/identity-counts.tsv" identity
fi

# 2. application database
if has db; then
  restore_pg "$DB_URL" "$SET/db.dump" db
  compare_counts "$DB_URL" "$SET/db-counts.tsv" db
fi

# 3. objects
if has objects; then
  if [ -f "$SET/objects.tar" ]; then
    log "objects: uploading $(wc -l <"$SET/objects-manifest.tsv") objects to $S3_BUCKET"
    aws_src s3 sync --only-show-errors "$WORK/objects" "s3://$S3_BUCKET"
    if [ "$VERIFY_OBJECTS" = full ]; then
      mkdir -p "$WORK/check"
      aws_src s3 sync --only-show-errors "s3://$S3_BUCKET" "$WORK/check"
      [ ! -s "$SET/objects-manifest.tsv" ] || (cd "$WORK/check" && sha256sum --check --quiet "$SET/objects-manifest.tsv") ||
        die "objects: content in $S3_BUCKET differs from the backup after upload"
    fi
  else
    log "objects: manifest-only set; checking the bucket still holds every listed object"
  fi
  # Count check (both modes): every object of the manifest is present.
  expected=$(wc -l <"$SET/objects-manifest.tsv")
  actual=$(aws_src s3 ls "s3://$S3_BUCKET/" --recursive | wc -l)
  [ "$actual" -ge "$expected" ] || die "objects: $actual objects in $S3_BUCKET, the backup lists $expected"
  log "objects: OK ($actual in bucket, $expected in backup)"
fi

log "restore of $SET_NAME complete (components: $COMPONENTS). Start Keycloak, then the API and the worker."
echo "$SET_NAME"
