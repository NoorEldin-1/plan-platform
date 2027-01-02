# shellcheck shell=bash
# Shared functions for backup.sh and restore.sh (sourced, never executed). See infrastructure/backup/README.md.
#
# Encryption: the key file decides the method. With BACKUP_AGE_RECIPIENT (the public half of the owner's key) no key
# file is needed to back up: each run uses an identity of its own that is thrown away, and every artifact also opens
# with the owner's private key, which stays offline until a restore.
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
  # Owner-only: 600 or 400. Anything else (group/other bits) and an unreadable mode are refused.
  mode=$(stat -L -c '%a' "$key" 2>/dev/null) || die "cannot read the mode of the key file $key"
  case $mode in
    600 | 400) ;;
    *) die "encryption key file $key must be mode 600 or 400 (is $mode); chmod 600 it" ;;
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

# recipient_kind <value>: pq (post-quantum, age1pq1..., what age-keygen makes since 1.4) or classic (X25519).
# age refuses to encrypt one file to both kinds.
recipient_kind() {
  if [[ $1 =~ ^age1pq1[0-9a-z]+$ ]] && [ ${#1} -gt 1900 ]; then echo pq
  elif [[ $1 =~ ^age1[0-9a-z]+$ ]] && [ ${#1} -eq 62 ]; then echo classic
  else return 1; fi
}

# valid_recipient <value>: fails unless it is an age public key.
valid_recipient() {
  recipient_kind "$1" >/dev/null || die "BACKUP_AGE_RECIPIENT is not an age public key"
}

# one_run_identity <dir>: prints the path of a fresh identity that dies with the work folder. It is of the same kind as
# BACKUP_AGE_RECIPIENT. age before 1.3 knows no -pq flag and makes classic keys only.
one_run_identity() {
  require_cmd age-keygen
  if [ "$(recipient_kind "$BACKUP_AGE_RECIPIENT")" = pq ]; then
    (umask 077 && age-keygen -pq -o "$1/run.key" 2>/dev/null)
  else
    (umask 077 && { age-keygen -pq=false -o "$1/run.key" || age-keygen -o "$1/run.key"; } 2>/dev/null)
  fi || die "cannot create the one-run identity"
  printf '%s\n' "$1/run.key"
}

# encrypt_stream <out> <key>: encrypts stdin into <out>. BACKUP_AGE_RECIPIENT, when set, is always an extra recipient,
# so a set made with a one-run identity opens with the offline private key.
encrypt_stream() {
  local out=$1 key=$2 method
  method=$(enc_method "$key")
  if [ "$method" = age ]; then
    require_cmd age age-keygen
    local recipient
    recipient=$(age-keygen -y "$key") || die "cannot derive the age recipient from $key"
    age --encrypt --recipient "$recipient" \
      ${BACKUP_AGE_RECIPIENT:+--recipient "$BACKUP_AGE_RECIPIENT"} --output "$out"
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
# Credentials go through the environment of the aws process only (bash prefix assignments), never argv.
aws_dst() {
  AWS_ACCESS_KEY_ID="${BACKUP_S3_ACCESS_KEY:-${AWS_ACCESS_KEY_ID:-}}" \
    AWS_SECRET_ACCESS_KEY="${BACKUP_S3_SECRET_KEY:-${AWS_SECRET_ACCESS_KEY:-}}" \
    AWS_DEFAULT_REGION="${BACKUP_S3_REGION:-${AWS_DEFAULT_REGION:-us-east-1}}" \
    AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    aws ${BACKUP_S3_ENDPOINT:+--endpoint-url "$BACKUP_S3_ENDPOINT"} "$@"
}

# aws CLI against the application object store (the same S3_* variables the API and worker use).
aws_src() {
  AWS_ACCESS_KEY_ID="${S3_ACCESS_KEY:-}" AWS_SECRET_ACCESS_KEY="${S3_SECRET_KEY:-}" \
    AWS_DEFAULT_REGION="${S3_REGION:-us-east-1}" \
    AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    aws ${S3_ENDPOINT:+--endpoint-url "$S3_ENDPOINT"} "$@"
}

# wait_s3 <aws-function> <label> <bucket>: waits (bounded) until the S3 endpoint answers a HEAD on the bucket, so a
# SeaweedFS that is still starting (or restarting after a rollback) does not fail the backup. Retried: connection
# errors, read/connect timeouts and 5xx answers (503 and similar). Anything else (bad credentials, missing bucket)
# returns at once and the real command that follows reports it. The bound is wall-clock: after
# BACKUP_S3_WAIT_SECONDS (default 120) of retryable errors it dies, so a real outage fails.
backup_now_s() { date +%s; }
wait_s3() {
  (
    local fn=$1 label=$2 bucket=$3 max=${BACKUP_S3_WAIT_SECONDS:-120} step=${BACKUP_S3_WAIT_INTERVAL:-3} start waited err
    [[ $max =~ ^[0-9]+$ ]] && [[ $step =~ ^[1-9][0-9]*$ ]] ||
      die "BACKUP_S3_WAIT_SECONDS must be a whole number and BACKUP_S3_WAIT_INTERVAL a whole number >= 1"
    err=$(mktemp)
    trap 'rm -f "$err"' EXIT
    start=$(backup_now_s)
    while :; do
      if "$fn" --cli-connect-timeout 5 --cli-read-timeout 10 s3api head-bucket --bucket "$bucket" >/dev/null 2>"$err"; then
        exit 0
      fi
      if ! grep -qiE 'could not connect to the endpoint|connection (was )?(refused|reset|closed)|connect timeout|read timeout|timed out|name or service not known|temporary failure in name resolution|an error occurred \((5[0-9]{2}|ServiceUnavailable|InternalError|SlowDown|RequestTimeout)\)' "$err"; then
        exit 0
      fi
      waited=$(($(backup_now_s) - start))
      if [ "$waited" -ge "$max" ]; then
        log "$(cat "$err")"
        die "$label: S3 endpoint still unreachable after ${max}s"
      fi
      log "$label: S3 endpoint not ready yet, retrying in ${step}s (${waited}/${max}s)"
      sleep "$step"
    done
  ) || exit 1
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
    # `aws s3 ls` exits 1 with no output for an empty prefix; any error text means a real failure.
    local out err rc=0
    err=$(mktemp)
    out=$(aws_dst s3 ls "$dest/" 2>"$err") || rc=$?
    if [ "$rc" -ne 0 ] && [ -s "$err" ]; then
      log "$(cat "$err")"
      rm -f "$err"
      die "cannot list $dest (S3 error above)"
    fi
    rm -f "$err"
    printf '%s\n' "$out" | awk '$1 == "PRE" { sub("/$", "", $2); print $2 }' |
      { grep -E "$PLAN_BACKUP_SET_RE" || true; } | sort
  fi
}

# Copies a finished local set directory to the destination. The set becomes visible atomically (local: rename;
# S3: SHA256SUMS, which marks a set complete, is uploaded last).
publish_set() {
  local src=$1 dest=${2%/} name
  name=$(basename "$src")
  if [ "$(dest_kind "$dest")" = local ]; then
    mkdir -p "$dest"
    [ ! -e "$dest/$name" ] || die "a backup set named $name already exists at $dest; refusing to overwrite it"
    rm -rf "$dest/.$name.partial"
    cp -R "$src" "$dest/.$name.partial"
    mv "$dest/.$name.partial" "$dest/$name"
  else
    local f
    [ -z "$(aws_dst s3 ls "$dest/$name/" 2>/dev/null)" ] ||
      die "a backup set named $name already exists at $dest; refusing to overwrite it"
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
#
# Connection URLs (postgresql://user:password@host:port/db?sslmode=...) are never passed on a command line, where
# `ps` on the host would show the password: `pg <url> <command...>` splits the URL into PGHOST/PGPORT/PGUSER/
# PGDATABASE/PGSSLMODE for that one process and puts the password into $PGPASSFILE (mode 600, inside the script's
# private work dir, removed on exit).

urldecode() {
  local s=${1//+/ }
  printf '%b' "${s//%/\\x}"
}

# Sets PGU_HOST PGU_PORT PGU_USER PGU_PASS PGU_DB PGU_SSLMODE from a URL.
pg_parse() {
  local u=$1 q re='^postgres(ql)?://(([^:@/]*)(:([^@/]*))?@)?([^:/?@]+)(:([0-9]+))?/([^?]+)([?](.*))?$'
  [[ $u =~ $re ]] ||
    die "unsupported database URL (expected postgresql://user:password@host:port/database)"
  PGU_USER=$(urldecode "${BASH_REMATCH[3]}")
  PGU_PASS=$(urldecode "${BASH_REMATCH[5]}")
  PGU_HOST=${BASH_REMATCH[6]}
  PGU_PORT=${BASH_REMATCH[8]:-5432}
  PGU_DB=$(urldecode "${BASH_REMATCH[9]}")
  q=${BASH_REMATCH[11]}
  PGU_SSLMODE=""
  re='(^|&)sslmode=([a-z-]+)(&|$)'
  if [[ $q =~ $re ]]; then PGU_SSLMODE=${BASH_REMATCH[2]}; fi
  return 0
}

pgpass_escape() {
  printf '%s' "$1" | sed -e 's/[\\:]/\\&/g'
}

# pg <url> <command> [args...]: runs a PostgreSQL client against <url> without the password on argv.
pg() {
  local url=$1 line
  shift
  : "${PGPASSFILE:?PGPASSFILE must point to the private password file of the script}"
  pg_parse "$url"
  if [ -n "$PGU_PASS" ]; then
    line="$(pgpass_escape "$PGU_HOST"):$PGU_PORT:$(pgpass_escape "$PGU_DB"):$(pgpass_escape "$PGU_USER"):$(pgpass_escape "$PGU_PASS")"
    touch "$PGPASSFILE" && chmod 600 "$PGPASSFILE"
    grep -qxF -- "$line" "$PGPASSFILE" || printf '%s\n' "$line" >>"$PGPASSFILE"
  fi
  PGHOST=$PGU_HOST PGPORT=$PGU_PORT PGUSER=$PGU_USER PGDATABASE=$PGU_DB \
    PGSSLMODE=${PGU_SSLMODE:-${PGSSLMODE:-prefer}} "$@"
}

# One row per table: "<schema>.<table>\t<rows>", ordered. Run inside the dump's snapshot (see dump_pg).
PLAN_COUNT_SQL="SELECT format('%I.%I', schemaname, tablename) || E'\\t' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM %I.%I', schemaname, tablename), false, true, '')))[1]::text FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1;"

pg_query() { # <url> <sql>: unaligned, tuples only
  pg "$1" psql -X -A -t -q -v ON_ERROR_STOP=1 --no-password -c "$2"
}

table_counts() {
  pg_query "$1" "$PLAN_COUNT_SQL"
}

# PID of the snapshot-holding psql, killed by the scripts' cleanup if a backup dies half way.
PLAN_COPROC_PID=""

# dump_pg <url> <out-encrypted> <counts-file> <key>
# Dumps (custom format) and counts rows from ONE exported snapshot, so the counts describe exactly the dump.
# The connecting role must read every row: a superuser or a role with BYPASSRLS (see README); pg_dump refuses
# (and the backup fails) when row-level security would hide rows.
dump_pg() {
  local url=$1 out=$2 counts=$3 key=$4 snap line to from complete=0 rc=0
  pg "$url" true # writes the password file entry before the coprocess starts
  coproc PGSNAP { pg "$url" psql -X -A -t -q -v ON_ERROR_STOP=1 --no-password 2>&1; }
  PLAN_COPROC_PID=$PGSNAP_PID to=${PGSNAP[1]} from=${PGSNAP[0]}
  printf '%s\n' 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;' 'SELECT pg_export_snapshot();' >&"$to"
  IFS= read -r -t 60 snap <&"$from" || die "could not open a snapshot session"
  [[ $snap =~ ^[0-9A-F]+-[0-9A-F]+(-[0-9]+)?$ ]] || die "could not export a snapshot: $snap"
  pg "$url" pg_dump --format=custom --compress=6 --no-password --snapshot="$snap" |
    encrypt_stream "$out" "$key" || die "pg_dump failed"
  printf '%s\n' "$PLAN_COUNT_SQL" "SELECT '__plan_end__';" >&"$to"
  : >"$counts"
  # No read timeout: counting a large table may take long. EOF without the end marker = psql died = failure.
  while IFS= read -r line <&"$from"; do
    if [ "$line" = __plan_end__ ]; then
      complete=1
      break
    fi
    case $line in
      *$'\t'*) printf '%s\n' "$line" >>"$counts" ;;
      *) die "row count query failed: $line" ;;
    esac
  done
  [ "$complete" = 1 ] || die "row counts incomplete: the snapshot session ended early"
  printf '%s\n' 'COMMIT;' '\q' >&"$to"
  wait "$PLAN_COPROC_PID" || rc=$?
  PLAN_COPROC_PID=""
  [ "$rc" = 0 ] || die "the snapshot session ended with an error (psql exit $rc)"
}

kill_coproc() {
  [ -z "${PLAN_COPROC_PID:-}" ] || kill "$PLAN_COPROC_PID" 2>/dev/null || true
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
      pg "$url" psql -X -A -t -q -v ON_ERROR_STOP=1 --no-password -v r="$role")" = 1 ] ||
      die "role $role does not exist in the target cluster; bootstrap the roles first (README: restore order)"
  done
}

user_table_count() {
  pg_query "$1" "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"
}
