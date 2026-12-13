# shellcheck shell=bash
# Shared functions for backup.sh and restore.sh (sourced, never executed). See infrastructure/backup/README.md.
#
# Encryption: the key file decides the method.
#   - an age identity file (a line starting with AGE-SECRET-KEY-, as written by `age-keygen`) -> age (X25519);
#   - anything else is a GPG symmetric passphrase file (AES256, at least 32 characters) -> gpg.
# Every artifact is encrypted while it is produced (streamed), so no plaintext dump is ever written to the
# destination. SHA256SUMS covers the encrypted artifacts; restore checks it before decrypting anything.

PLAN_BACKUP_SET_RE='^[0-9]{8}T[0-9]{6}Z$'
PLAN_BACKUP_METRIC='plan_backup_last_success_timestamp_seconds'

log() { printf '[%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() {
  log "ERROR: $*"
  exit 1
}

require_cmd() {
  local c
  for c in "$@"; do
    command -v "$c" >/dev/null 2>&1 || die "required command not found: $c"
  done
}

# --- encryption ---------------------------------------------------------------------------------------------------

# Prints "age" or "gpg" for a key file, after checking it is usable and not readable by other users.
enc_method() {
  local key=$1 mode
  [ -n "$key" ] || die "BACKUP_ENCRYPTION_KEY_FILE is not set"
  [ -f "$key" ] && [ -r "$key" ] || die "encryption key file not readable: $key"
  [ -s "$key" ] || die "encryption key file is empty: $key"
  mode=$(stat -c '%a' "$key" 2>/dev/null || echo 600)
  case $mode in
    *[1-7]) die "encryption key file $key is accessible by other users (mode $mode); chmod 600 it" ;;
  esac
  if grep -q '^AGE-SECRET-KEY-' "$key"; then
    echo age
  else
    local len
    len=$(head -n1 "$key" | tr -d '\r\n' | wc -c)
    [ "$len" -ge 32 ] || die "GPG passphrase in $key is shorter than 32 characters"
    echo gpg
  fi
}

# File extension of encrypted artifacts for a method.
enc_ext() { [ "$1" = age ] && echo age || echo gpg; }

# encrypt_stream <out> <key>: encrypts stdin into <out>.
encrypt_stream() {
  local out=$1 key=$2 method
  method=$(enc_method "$key")
  if [ "$method" = age ]; then
    require_cmd age age-keygen
    local recipient
    recipient=$(age-keygen -y "$key") || die "cannot derive the age recipient from $key"
    age --encrypt --recipient "$recipient" --output "$out"
  else
    require_cmd gpg
    gpg --batch --yes --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-file "$key" \
      --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 --output "$out"
  fi
}

# decrypt_stream <in> <key>: decrypts <in> to stdout. Fails (non-zero) on a wrong key or a damaged file.
decrypt_stream() {
  local in=$1 key=$2 method
  method=$(enc_method "$key")
  if [ "$method" = age ]; then
    require_cmd age
    age --decrypt --identity "$key" "$in"
  else
    require_cmd gpg
    gpg --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-file "$key" --decrypt "$in"
  fi
}

# decrypt_file <in> <out> <key>
decrypt_file() {
  decrypt_stream "$1" "$3" >"$2" || die "cannot decrypt $(basename "$1"): wrong key or damaged file"
}

# A private GnuPG home so gpg never touches (or depends on) the operator's keyring.
init_gnupg_home() {
  GNUPGHOME=$(mktemp -d)
  chmod 700 "$GNUPGHOME"
  export GNUPGHOME
}

# --- destinations -------------------------------------------------------------------------------------------------

dest_kind() {
  case $1 in
    s3://*) echo s3 ;;
    /*) echo local ;;
    *) die "BACKUP_DESTINATION must be an absolute directory or an s3://bucket/prefix URL (got: $1)" ;;
  esac
}

# aws CLI against the backup destination (BACKUP_S3_*), falling back to the standard AWS_* environment.
aws_dst() {
  env AWS_ACCESS_KEY_ID="${BACKUP_S3_ACCESS_KEY:-${AWS_ACCESS_KEY_ID:-}}" \
    AWS_SECRET_ACCESS_KEY="${BACKUP_S3_SECRET_KEY:-${AWS_SECRET_ACCESS_KEY:-}}" \
    AWS_DEFAULT_REGION="${BACKUP_S3_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}" \
    AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    aws ${BACKUP_S3_ENDPOINT:+--endpoint-url "$BACKUP_S3_ENDPOINT"} "$@"
}

# aws CLI against the application object store (the same S3_* variables the API and worker use).
aws_src() {
  env AWS_ACCESS_KEY_ID="${S3_ACCESS_KEY:-}" AWS_SECRET_ACCESS_KEY="${S3_SECRET_KEY:-}" \
    AWS_DEFAULT_REGION="${S3_REGION:-us-east-1}" \
    AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    aws ${S3_ENDPOINT:+--endpoint-url "$S3_ENDPOINT"} "$@"
}

# Lists complete backup sets (oldest first) at a destination.
list_sets() {
  local dest=${1%/}
  if [ "$(dest_kind "$dest")" = local ]; then
    [ -d "$dest" ] || return 0
    local d
    for d in "$dest"/*/; do
      d=${d%/}
      [ -f "$d/SHA256SUMS" ] && basename "$d"
    done | grep -E "$PLAN_BACKUP_SET_RE" | sort || true
  else
    aws_dst s3 ls "$dest/" | awk '$1 == "PRE" { sub("/$", "", $2); print $2 }' |
      grep -E "$PLAN_BACKUP_SET_RE" | sort || true
  fi
}

# Copies a finished local set directory to the destination. The set becomes visible atomically (local: rename;
# S3: SHA256SUMS, which marks a set complete, is uploaded last).
publish_set() {
  local src=$1 dest=${2%/} name
  name=$(basename "$src")
  if [ "$(dest_kind "$dest")" = local ]; then
    mkdir -p "$dest"
    rm -rf "$dest/.$name.partial"
    cp -R "$src" "$dest/.$name.partial"
    mv "$dest/.$name.partial" "$dest/$name"
  else
    local f
    for f in "$src"/*; do
      [ "$(basename "$f")" = SHA256SUMS ] && continue
      aws_dst s3 cp --only-show-errors "$f" "$dest/$name/$(basename "$f")"
    done
    aws_dst s3 cp --only-show-errors "$src/SHA256SUMS" "$dest/$name/SHA256SUMS"
  fi
}

# Copies a set from the destination into a local directory.
fetch_set() {
  local dest=${1%/} name=$2 into=$3
  mkdir -p "$into"
  if [ "$(dest_kind "$dest")" = local ]; then
    [ -f "$dest/$name/SHA256SUMS" ] || die "backup set not found or incomplete: $dest/$name"
    cp -R "$dest/$name/." "$into/"
  else
    aws_dst s3 cp --only-show-errors --recursive "$dest/$name/" "$into/"
    [ -f "$into/SHA256SUMS" ] || die "backup set not found or incomplete: $dest/$name"
  fi
}

remove_set() {
  local dest=${1%/} name=$2
  [[ $name =~ $PLAN_BACKUP_SET_RE ]] || die "refusing to remove a non-backup path: $name"
  if [ "$(dest_kind "$dest")" = local ]; then
    rm -rf "${dest:?}/$name"
  else
    aws_dst s3 rm --only-show-errors --recursive "$dest/$name/"
  fi
}

# Seconds since the epoch for a set name (YYYYMMDDTHHMMSSZ).
set_epoch() {
  local n=$1
  date -u -d "${n:0:4}-${n:4:2}-${n:6:2} ${n:9:2}:${n:11:2}:${n:13:2}" +%s
}

# prune_sets <dest> <days> [now_epoch]: removes sets older than <days>; the newest set is always kept.
prune_sets() {
  local dest=$1 days=$2 now=${3:-$(date -u +%s)} cutoff newest n
  [[ $days =~ ^[0-9]+$ ]] && [ "$days" -ge 1 ] || die "BACKUP_RETENTION_DAYS must be a whole number >= 1 (got: $days)"
  cutoff=$((now - days * 86400))
  newest=$(list_sets "$dest" | tail -n1)
  for n in $(list_sets "$dest"); do
    [ "$n" = "$newest" ] && continue
    if [ "$(set_epoch "$n")" -lt "$cutoff" ]; then
      log "retention: removing $n (older than $days days)"
      remove_set "$dest" "$n"
    fi
  done
}

# --- metrics ------------------------------------------------------------------------------------------------------

# write_prom <dir> <epoch>: atomically writes backup_last_success.prom for the node-exporter textfile collector.
write_prom() {
  local dir=$1 ts=$2 tmp
  mkdir -p "$dir"
  tmp=$(mktemp "$dir/.backup_last_success.prom.XXXXXX")
  {
    echo "# HELP $PLAN_BACKUP_METRIC Unix time of the last successful PLAN backup."
    echo "# TYPE $PLAN_BACKUP_METRIC gauge"
    echo "$PLAN_BACKUP_METRIC $ts"
  } >"$tmp"
  chmod 644 "$tmp"
  mv "$tmp" "$dir/backup_last_success.prom"
}

# --- PostgreSQL ---------------------------------------------------------------------------------------------------

# One row per table: "<schema>.<table>\t<rows>", ordered. Run inside the dump's snapshot (see dump_pg).
PLAN_COUNT_SQL="SELECT format('%I.%I', schemaname, tablename) || E'\\t' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', schemaname, tablename), false, true, '')))[1]::text FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1;"

table_counts() {
  psql "$1" -X -A -t -q -v ON_ERROR_STOP=1 -c "$PLAN_COUNT_SQL"
}

# dump_pg <url> <out-encrypted> <counts-file> <key>
# Dumps (custom format) and counts rows from ONE exported snapshot, so the counts describe exactly the dump.
# The connecting role must read every row: a superuser or a role with BYPASSRLS (see README).
dump_pg() {
  local url=$1 out=$2 counts=$3 key=$4 snap line pid to from
  coproc PGSNAP { psql "$url" -X -A -t -q -v ON_ERROR_STOP=1 2>&1; }
  pid=$PGSNAP_PID to=${PGSNAP[1]} from=${PGSNAP[0]}
  printf '%s\n' 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' 'SELECT pg_export_snapshot();' >&"$to"
  IFS= read -r -t 60 snap <&"$from" || die "could not open a snapshot session"
  [[ $snap =~ ^[0-9A-F]+-[0-9A-F]+(-[0-9]+)?$ ]] || die "could not export a snapshot: $snap"
  pg_dump --format=custom --compress=6 --no-password --snapshot="$snap" --dbname="$url" |
    encrypt_stream "$out" "$key" || die "pg_dump failed"
  printf '%s\n' "$PLAN_COUNT_SQL" "SELECT '__plan_end__';" >&"$to"
  : >"$counts"
  while IFS= read -r -t 600 line <&"$from"; do
    [ "$line" = __plan_end__ ] && break
    case $line in
      *$'\t'*) printf '%s\n' "$line" >>"$counts" ;;
      *) die "row count query failed: $line" ;;
    esac
  done
  printf '%s\n' 'COMMIT;' '\q' >&"$to"
  wait "$pid" 2>/dev/null || true
}

# Roles a custom-format dump assigns ownership to (they must exist before restoring).
dump_owner_roles() {
  pg_restore --schema-only --file=- "$1" | sed -n 's/^ALTER .* OWNER TO \([^;]*\);$/\1/p' | tr -d '"' | sort -u
}

# Fails unless every role exists in the target cluster.
require_roles() {
  local url=$1 role
  shift
  for role in "$@"; do
    [ "$(printf '%s\n' "SELECT 1 FROM pg_roles WHERE rolname = :'r';" |
      psql "$url" -X -A -t -q -v ON_ERROR_STOP=1 -v r="$role")" = 1 ] ||
      die "role $role does not exist in the target cluster; bootstrap the roles first (README: restore order)"
  done
}

user_table_count() {
  psql "$1" -X -A -t -q -v ON_ERROR_STOP=1 \
    -c "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"
}
