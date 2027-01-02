#!/usr/bin/env bash
# PLAN backup: application database, identity (Keycloak) database, object storage. Encrypted, checksummed,
# pruned by age, and on success writes backup_last_success.prom for the node-exporter textfile collector.
#
# Usage: backup.sh            (configuration through the environment; see infrastructure/backup/README.md)
#
# Required:
#   BACKUP_DESTINATION            absolute directory or s3://bucket/prefix
#   BACKUP_AGE_RECIPIENT          age public key (age1...): nothing on this host can open the sets. Or, instead,
#   BACKUP_ENCRYPTION_KEY_FILE    age identity file or GPG passphrase file (mode 600)
#   BACKUP_RETENTION_DAYS         sets older than this are removed (the newest set is always kept)
# Per component (BACKUP_COMPONENTS, default "db,identity,objects"):
#   db        BACKUP_DATABASE_URL       superuser or BYPASSRLS role on the PLAN database
#   identity  KEYCLOAK_DATABASE_URL     Keycloak's database
#   objects   S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY S3_SECRET_KEY [S3_REGION]; BACKUP_OBJECTS_MODE=sync|manifest
#             S3_CREDENTIALS_FILE (two lines: access key, secret key) instead of the two key variables
# Optional:
#   BACKUP_REQUIRE_OFFSITE=1 refuses a local destination, unless BACKUP_OFFSITE_MODE=pull says that another host
#   fetches the sets,
#   BACKUP_TEXTFILE_DIR (default /var/lib/node_exporter/textfile_collector), BACKUP_S3_ENDPOINT,
#   BACKUP_S3_ACCESS_KEY, BACKUP_S3_SECRET_KEY, BACKUP_S3_REGION (S3 destination), BACKUP_WORK_DIR (temp space),
#   BACKUP_S3_WAIT_SECONDS (default 120; how long to wait for the object store before failing).
set -Eeuo pipefail
umask 077

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib.sh
. "$HERE/lib.sh"

case ${1:-} in
  -h | --help)
    sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  '') ;;
  *) die "unknown argument: $1 (configuration is read from the environment)" ;;
esac

: "${BACKUP_DESTINATION:?BACKUP_DESTINATION is required}"
[ -n "${BACKUP_ENCRYPTION_KEY_FILE:-}${BACKUP_AGE_RECIPIENT:-}" ] ||
  die "BACKUP_AGE_RECIPIENT or BACKUP_ENCRYPTION_KEY_FILE is required"
[ -z "${BACKUP_AGE_RECIPIENT:-}" ] || valid_recipient "$BACKUP_AGE_RECIPIENT"
: "${BACKUP_RETENTION_DAYS:?BACKUP_RETENTION_DAYS is required}"
COMPONENTS=${BACKUP_COMPONENTS:-db,identity,objects}
OBJECTS_MODE=${BACKUP_OBJECTS_MODE:-sync}
TEXTFILE_DIR=${BACKUP_TEXTFILE_DIR:-/var/lib/node_exporter/textfile_collector}

[[ $BACKUP_RETENTION_DAYS =~ ^[0-9]+$ ]] && [ "$BACKUP_RETENTION_DAYS" -ge 1 ] ||
  die "BACKUP_RETENTION_DAYS must be a whole number >= 1 (got: $BACKUP_RETENTION_DAYS)"
dest_kind "$BACKUP_DESTINATION" >/dev/null
if [ "${BACKUP_REQUIRE_OFFSITE:-0}" = 1 ] && [ "$(dest_kind "$BACKUP_DESTINATION")" = local ] &&
  [ "${BACKUP_OFFSITE_MODE:-}" != pull ]; then
  die "BACKUP_REQUIRE_OFFSITE=1: set an s3:// destination, or BACKUP_OFFSITE_MODE=pull when another host fetches the sets"
fi
if [ -n "${S3_CREDENTIALS_FILE:-}" ]; then
  [ -r "$S3_CREDENTIALS_FILE" ] || die "S3_CREDENTIALS_FILE is not readable"
  { IFS= read -r S3_ACCESS_KEY && IFS= read -r S3_SECRET_KEY; } <"$S3_CREDENTIALS_FILE" ||
    die "S3_CREDENTIALS_FILE needs two lines: access key, secret key"
  export S3_ACCESS_KEY S3_SECRET_KEY
fi
has() { [[ ",$COMPONENTS," == *",$1,"* ]]; }
for c in ${COMPONENTS//,/ }; do
  case $c in db | identity | objects) ;; *) die "unknown component in BACKUP_COMPONENTS: $c" ;; esac
done
case $OBJECTS_MODE in sync | manifest) ;; *) die "BACKUP_OBJECTS_MODE must be sync or manifest" ;; esac

WORK=$(mktemp -d "${BACKUP_WORK_DIR:-${TMPDIR:-/tmp}}/plan-backup.XXXXXX")
init_gnupg_home
export PGPASSFILE="$WORK/pgpass"
cleanup() {
  kill_coproc
  rm -rf "$WORK" "$GNUPGHOME"
}
trap cleanup EXIT
trap 'log "backup FAILED (line $LINENO)"' ERR
[ -n "${BACKUP_ENCRYPTION_KEY_FILE:-}" ] || BACKUP_ENCRYPTION_KEY_FILE=$(one_run_identity "$WORK")

METHOD=$(enc_method "$BACKUP_ENCRYPTION_KEY_FILE")
EXT=$(enc_ext "$METHOD")
require_cmd sha256sum tar date
if has db || has identity; then require_cmd psql pg_dump pg_restore; fi
if has objects || [ "$(dest_kind "$BACKUP_DESTINATION")" = s3 ]; then require_cmd aws; fi
if has db; then : "${BACKUP_DATABASE_URL:?BACKUP_DATABASE_URL is required for the db component}"; fi
if has identity; then : "${KEYCLOAK_DATABASE_URL:?KEYCLOAK_DATABASE_URL is required for the identity component}"; fi
if has objects; then : "${S3_BUCKET:?S3_BUCKET is required for the objects component}"; fi

# One backup at a time.
if command -v flock >/dev/null 2>&1; then
  exec 9>"${BACKUP_LOCK_FILE:-${TMPDIR:-/tmp}/plan-backup.lock}"
  flock -n 9 || die "another backup is running"
fi

NAME=$(date -u +%Y%m%dT%H%M%SZ)
SET="$WORK/$NAME"
mkdir -p "$SET"
log "backup $NAME -> $BACKUP_DESTINATION (components: $COMPONENTS, encryption: $METHOD)"

migration_head=""
if has db; then
  log "db: pg_dump (custom format) + row counts from one snapshot"
  dump_pg "$BACKUP_DATABASE_URL" "$SET/db.dump.$EXT" "$WORK/db-counts.tsv" "$BACKUP_ENCRYPTION_KEY_FILE"
  encrypt_stream "$SET/db-counts.tsv.$EXT" "$BACKUP_ENCRYPTION_KEY_FILE" <"$WORK/db-counts.tsv"
  migration_head=$(pg_query "$BACKUP_DATABASE_URL" \
    "SELECT CASE WHEN to_regclass('public._prisma_migrations') IS NULL THEN '' ELSE (SELECT coalesce(max(migration_name), '') FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) END")
  log "db: $(wc -l <"$WORK/db-counts.tsv") tables, migration head ${migration_head:-none}"
  # A valid-looking dump of the wrong (or an empty) database must never count as a good backup: it would refresh
  # the metric and let retention age out the real sets.
  [ -s "$WORK/db-counts.tsv" ] || die "db: no tables in $(pg_parse "$BACKUP_DATABASE_URL"; echo "$PGU_DB") (wrong database?)"
  [ -n "$migration_head" ] || die "db: no applied PLAN migration found (wrong database?)"
  if [ "${BACKUP_ALLOW_EMPTY:-0}" != 1 ]; then
    orgs=$(awk -F'\t' '$1 == "public.organizations" { print $2 }' "$WORK/db-counts.tsv")
    [ "${orgs:-0}" -gt 0 ] || die "db: the organizations table is empty or missing (set BACKUP_ALLOW_EMPTY=1 for a fresh install)"
  fi
fi

if has identity; then
  log "identity: pg_dump of the Keycloak database"
  dump_pg "$KEYCLOAK_DATABASE_URL" "$SET/identity.dump.$EXT" "$WORK/identity-counts.tsv" "$BACKUP_ENCRYPTION_KEY_FILE"
  encrypt_stream "$SET/identity-counts.tsv.$EXT" "$BACKUP_ENCRYPTION_KEY_FILE" <"$WORK/identity-counts.tsv"
  realms=$(awk -F'\t' '$1 == "public.realm" { print $2 }' "$WORK/identity-counts.tsv")
  [ "${realms:-0}" -gt 0 ] || die "identity: no Keycloak realm in this database (wrong database?)"
fi

if has objects; then
  wait_s3 aws_src "objects" "$S3_BUCKET"
  if [ "$OBJECTS_MODE" = sync ]; then
    log "objects: copying bucket $S3_BUCKET"
    mkdir -p "$WORK/objects"
    aws_src s3 sync --only-show-errors "s3://$S3_BUCKET" "$WORK/objects"
    (cd "$WORK/objects" && find . -type f -print0 | sort -z | xargs -0 -r sha256sum) >"$WORK/objects-manifest.tsv"
    tar -C "$WORK/objects" -cf - . | encrypt_stream "$SET/objects.tar.$EXT" "$BACKUP_ENCRYPTION_KEY_FILE"
    rm -rf "$WORK/objects"
  else
    log "objects: manifest only (keys, sizes, ETags) of bucket $S3_BUCKET"
    # The listing itself must succeed (credentials, endpoint, bucket); only "no objects" (None) is filtered out.
    aws_src s3api list-objects-v2 --bucket "$S3_BUCKET" --output text \
      --query 'Contents[].[Key,Size,ETag]' >"$WORK/objects-list.txt" || die "objects: cannot list bucket $S3_BUCKET"
    { grep -v '^None$' "$WORK/objects-list.txt" || [ $? -eq 1 ]; } >"$WORK/objects-manifest.tsv"
  fi
  encrypt_stream "$SET/objects-manifest.tsv.$EXT" "$BACKUP_ENCRYPTION_KEY_FILE" <"$WORK/objects-manifest.tsv"
  log "objects: $(wc -l <"$WORK/objects-manifest.tsv") objects in the manifest"
fi

# Plain metadata (no data, no secrets): what the set contains and how to restore it.
files=$(cd "$SET" && ls -1 | sort | sed 's/.*/"&"/' | paste -sd, -)
cat >"$SET/MANIFEST.json" <<EOF
{
  "format": 1,
  "name": "$NAME",
  "createdAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "components": "$COMPONENTS",
  "objectsMode": "$OBJECTS_MODE",
  "encryption": "$METHOD",
  "migrationHead": "$migration_head",
  "pgDump": "$( (pg_dump --version 2>/dev/null || echo none) | head -n1)",
  "files": [$files]
}
EOF

# Self-check before publishing: every artifact decrypts with the key; every dump is a readable archive.
for f in "$SET"/*."$EXT"; do
  case $f in
    # pg_restore --list stops after the table of contents; drain the rest so the decryptor never hits a closed
    # pipe (SIGPIPE + pipefail failed large dumps at random), while keeping pg_restore's own exit status.
    *.dump."$EXT") decrypt_stream "$f" "$BACKUP_ENCRYPTION_KEY_FILE" |
      { pg_restore --list >/dev/null; rc=$?; cat >/dev/null; exit "$rc"; } ||
      die "self-check failed: $(basename "$f") is not a readable dump" ;;
    *) decrypt_stream "$f" "$BACKUP_ENCRYPTION_KEY_FILE" >/dev/null || die "self-check failed: $(basename "$f")" ;;
  esac
done
(cd "$SET" && sha256sum -- * >SHA256SUMS)

publish_set "$SET" "$BACKUP_DESTINATION"
log "published $NAME"
prune_sets "$BACKUP_DESTINATION" "$BACKUP_RETENTION_DAYS"
write_prom "$TEXTFILE_DIR" "$(date -u +%s)"
log "backup $NAME OK; metric written to $TEXTFILE_DIR/backup_last_success.prom"
echo "$NAME"
