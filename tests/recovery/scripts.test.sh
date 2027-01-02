#!/usr/bin/env bash
# Unit tests for infrastructure/backup (no database, no object store): encryption round trips with age and GPG,
# wrong-key and damaged-set failures, key-file checks, retention pruning, the textfile metric, argument checks.
# Runs in CI (job `recovery`) on the runner and inside the backup image. Needs bash, age, gpg, GNU coreutils.
#   bash tests/recovery/scripts.test.sh [path/to/infrastructure/backup]
set -uo pipefail

SCRIPTS=${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../infrastructure/backup" && pwd)}
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
export GNUPGHOME="$T/gnupg"
mkdir -m 700 "$GNUPGHOME"
# shellcheck source=../../infrastructure/backup/lib.sh
. "$SCRIPTS/lib.sh"

pass=0
fail=0
ok() {
  pass=$((pass + 1))
  echo "ok   - $1"
}
ko() {
  fail=$((fail + 1))
  echo "FAIL - $1"
}
# expect_fail <name> <command...>: the command must exit non-zero (run in a subshell: die() exits).
expect_fail() {
  local name=$1
  shift
  if ("$@") >"$T/out" 2>&1; then ko "$name (unexpectedly succeeded)"; else ok "$name"; fi
}

# flip_byte <file> <offset> <name>: XORs one byte with 0xFF (so it always changes, unlike overwriting it with a fixed
# value that may already be there) and reports a failure unless the file really differs afterwards.
flip_byte() {
  local f=$1 off=$2 name=$3 orig byte
  orig=$(mktemp "$T/flip.XXXXXX")
  cp "$f" "$orig"
  byte=$(od -An -tu1 -j "$off" -N1 "$f" | tr -d ' ')
  # shellcheck disable=SC2059
  printf "$(printf '\\%03o' $((byte ^ 255)))" | dd of="$f" bs=1 seek="$off" conv=notrunc 2>/dev/null
  if cmp -s "$orig" "$f"; then ko "$name: the corruption did not change the file"; else ok "$name: the file was really corrupted"; fi
  rm -f "$orig"
}

age-keygen -o "$T/age.key" 2>/dev/null && chmod 600 "$T/age.key"
age-keygen -o "$T/age-other.key" 2>/dev/null && chmod 600 "$T/age-other.key"
printf '%s\n' "correct horse battery staple 0123456789 abcdef" >"$T/gpg.pass" && chmod 600 "$T/gpg.pass"
printf '%s\n' "a different passphrase entirely 0123456789 xyz" >"$T/gpg-other.pass" && chmod 600 "$T/gpg-other.pass"
head -c 200000 /dev/urandom >"$T/plain.bin"

# --- encryption -----------------------------------------------------------------------------------------------
for m in age gpg; do
  if [ $m = age ]; then key=$T/age.key other=$T/age-other.key; else key=$T/gpg.pass other=$T/gpg-other.pass; fi
  [ "$(enc_method "$key")" = $m ] && ok "$m: key file detected as $m" || ko "$m: key file detection"
  encrypt_stream "$T/c.$m" "$key" <"$T/plain.bin"
  if cmp -s "$T/plain.bin" "$T/c.$m"; then ko "$m: ciphertext differs from plaintext"; else ok "$m: ciphertext differs from plaintext"; fi
  printf 'PLAN-BACKUP-CANARY-%s\n' {1..50} | encrypt_stream "$T/canary.$m" "$key"
  if grep -qa 'PLAN-BACKUP-CANARY' "$T/canary.$m"; then ko "$m: plaintext leaked"; else ok "$m: no plaintext in the ciphertext"; fi
  decrypt_stream "$T/c.$m" "$key" >"$T/d.$m" && cmp -s "$T/plain.bin" "$T/d.$m" &&
    ok "$m: round trip restores the exact bytes" || ko "$m: round trip"
  expect_fail "$m: decrypting with the wrong key fails" decrypt_file "$T/c.$m" "$T/w.$m" "$other"
  flip_byte "$T/c.$m" 100 "$m: damaged ciphertext"
  expect_fail "$m: a damaged ciphertext fails to decrypt" decrypt_file "$T/c.$m" "$T/w.$m" "$key"
done

printf 'short\n' >"$T/short.pass" && chmod 600 "$T/short.pass"
expect_fail "gpg: a passphrase under 32 characters is refused" enc_method "$T/short.pass"
: >"$T/empty.key" && chmod 600 "$T/empty.key"
expect_fail "an empty key file is refused" enc_method "$T/empty.key"
cp "$T/age.key" "$T/open.key" && chmod 644 "$T/open.key"
expect_fail "a key file readable by other users is refused" enc_method "$T/open.key"
chmod 640 "$T/open.key"
expect_fail "a group-readable key file is refused" enc_method "$T/open.key"
chmod 400 "$T/open.key"
[ "$(enc_method "$T/open.key")" = age ] && ok "a read-only (400) key file is accepted" || ko "400 key file"
expect_fail "a missing key file is refused" enc_method "$T/nope.key"

# --- destinations and retention -------------------------------------------------------------------------------
expect_fail "a relative destination is refused" dest_kind "backups"
[ "$(dest_kind /var/backups)" = local ] && ok "absolute path is a local destination" || ko "local destination"
[ "$(dest_kind s3://bucket/prefix)" = s3 ] && ok "s3:// is an S3 destination" || ko "s3 destination"

D=$T/dest
now=$(date -u +%s)
mkset() {
  local n
  n=$(date -u -d "@$(($now - $1 * 86400))" +%Y%m%dT%H%M%SZ)
  mkdir -p "$D/$n" && touch "$D/$n/SHA256SUMS"
  echo "$n"
}
old=$(mkset 10)
mid=$(mkset 3)
newest=$(mkset 0)
mkdir -p "$D/20200101T000000Z" # incomplete (no SHA256SUMS): never listed, never touched
mkdir -p "$D/not-a-backup"
[ "$(list_sets "$D" | tr '\n' ' ')" = "$old $mid $newest " ] && ok "list_sets lists complete sets oldest first" ||
  ko "list_sets: $(list_sets "$D" | tr '\n' ' ')"
prune_sets "$D" 7 "$now" 2>/dev/null
[ ! -e "$D/$old" ] && [ -d "$D/$mid" ] && [ -d "$D/$newest" ] && ok "retention removes only sets older than 7 days" ||
  ko "retention 7 days"
[ -d "$D/not-a-backup" ] && [ -d "$D/20200101T000000Z" ] && ok "retention leaves foreign and incomplete dirs alone" ||
  ko "retention touched foreign dirs"
prune_sets "$D" 1 "$((now + 30 * 86400))" 2>/dev/null
[ -d "$D/$newest" ] && [ ! -e "$D/$mid" ] && ok "retention always keeps the newest set" || ko "newest kept"
expect_fail "retention 0 is refused" prune_sets "$D" 0
expect_fail "a non-numeric retention is refused" prune_sets "$D" abc
expect_fail "remove_set refuses a non-backup name" remove_set "$D" "not-a-backup"

# --- database URLs: the password goes to PGPASSFILE, never to argv ------------------------------------------------
export PGPASSFILE="$T/pgpass"
pg 'postgresql://us%40er:p%3Aa%40ss%2Fw@db.example:6543/plan?sslmode=require' sh -c 'echo "$PGHOST|$PGPORT|$PGUSER|$PGDATABASE|$PGSSLMODE" "$#"' _ >"$T/pgenv"
[ "$(cat "$T/pgenv")" = "db.example|6543|us@er|plan|require 0" ] && ok "a database URL becomes PG* environment" ||
  ko "pg env: $(cat "$T/pgenv")"
grep -qxF 'db.example:6543:plan:us@er:p\:a@ss/w' "$PGPASSFILE" && ok "the password is written to PGPASSFILE (escaped)" ||
  ko "pgpass: $(cat "$PGPASSFILE")"
[ "$(stat -c %a "$PGPASSFILE")" = 600 ] && ok "PGPASSFILE is mode 600" || ko "pgpass mode"
pg 'postgresql://u:secret@h/d' sh -c 'cat /proc/$$/cmdline 2>/dev/null | tr "\0" " "' >"$T/argv"
grep -q secret "$T/argv" && ko "password visible in argv" || ok "the password is not on the command line"
expect_fail "a malformed database URL is refused" pg 'mysql://x' true

# --- metric ---------------------------------------------------------------------------------------------------
write_prom "$T/textfile" 1765000000
f=$T/textfile/backup_last_success.prom
grep -qx 'plan_backup_last_success_timestamp_seconds 1765000000' "$f" && ok "metric line written" || ko "metric line"
grep -qx '# TYPE plan_backup_last_success_timestamp_seconds gauge' "$f" && ok "metric TYPE gauge" || ko "metric TYPE"
[ "$(stat -c %a "$f")" = 644 ] && ok "metric file is world-readable for node-exporter" || ko "metric mode $(stat -c %a "$f")"
[ -z "$(find "$T/textfile" -name '.backup_last_success*')" ] && ok "no temp file left behind" || ko "temp file left"

# --- entrypoint argument checks (fail before touching anything) -----------------------------------------------
benv=(BACKUP_DESTINATION="$T/b" BACKUP_ENCRYPTION_KEY_FILE="$T/age.key" BACKUP_RETENTION_DAYS=7 BACKUP_TEXTFILE_DIR="$T/tf")
expect_fail "backup.sh without BACKUP_DESTINATION fails" env -u BACKUP_DESTINATION BACKUP_ENCRYPTION_KEY_FILE="$T/age.key" BACKUP_RETENTION_DAYS=7 bash "$SCRIPTS/backup.sh"
expect_fail "backup.sh without BACKUP_ENCRYPTION_KEY_FILE fails" env BACKUP_DESTINATION="$T/b" BACKUP_RETENTION_DAYS=7 bash "$SCRIPTS/backup.sh"
expect_fail "backup.sh without BACKUP_RETENTION_DAYS fails" env BACKUP_DESTINATION="$T/b" BACKUP_ENCRYPTION_KEY_FILE="$T/age.key" bash "$SCRIPTS/backup.sh"
expect_fail "backup.sh with retention 0 fails" env "${benv[@]}" BACKUP_RETENTION_DAYS=0 bash "$SCRIPTS/backup.sh"
expect_fail "backup.sh with an unknown component fails" env "${benv[@]}" BACKUP_COMPONENTS=db,photos bash "$SCRIPTS/backup.sh"
expect_fail "backup.sh db component without BACKUP_DATABASE_URL fails" env -u BACKUP_DATABASE_URL "${benv[@]}" BACKUP_COMPONENTS=db bash "$SCRIPTS/backup.sh"
[ ! -e "$T/tf/backup_last_success.prom" ] && ok "a failed backup writes no success metric" || ko "metric written on failure"

# --- a whole backup.sh run with a stand-in for the object store: public-key mode, off-site guard, credentials file ----
mkdir -p "$T/bin" "$T/run-work"
cat >"$T/bin/aws" <<'AWS'
#!/usr/bin/env bash
# Stand-in for the AWS CLI: "s3 sync <bucket> <dir>" leaves one object; the keys it was given are recorded.
printf '%s|%s\n' "$AWS_ACCESS_KEY_ID" "$AWS_SECRET_ACCESS_KEY" >>"$FAKE_AWS_LOG"
if [[ " $* " == *" sync "* ]]; then printf 'object body\n' >"${!#}/object.txt"; fi
AWS
chmod 755 "$T/bin/aws"
recipient=$(age-keygen -y "$T/age.key")
run_backup() { # <NAME=value...>: objects only, into $T/pub
  env -u BACKUP_ENCRYPTION_KEY_FILE PATH="$T/bin:$PATH" FAKE_AWS_LOG="$T/aws.log" BACKUP_DESTINATION="$T/pub" \
    BACKUP_RETENTION_DAYS=7 BACKUP_TEXTFILE_DIR="$T/pub-tf" BACKUP_WORK_DIR="$T/run-work" BACKUP_COMPONENTS=objects \
    BACKUP_LOCK_FILE="$T/run.lock" S3_BUCKET=plan S3_ACCESS_KEY=env-access S3_SECRET_KEY=env-secret "$@" \
    bash "$SCRIPTS/backup.sh"
}
if name=$(run_backup BACKUP_AGE_RECIPIENT="$recipient" 2>"$T/pub.log"); then ok "a backup needs only the public key"; else ko "public-key backup: $(tail -n3 "$T/pub.log")"; fi
penv=(BACKUP_DESTINATION="$T/pub" BACKUP_WORK_DIR="$T/run-work")
env "${penv[@]}" BACKUP_ENCRYPTION_KEY_FILE="$T/age.key" bash "$SCRIPTS/restore.sh" --verify-only >"$T/out" 2>&1 &&
  ok "the offline private key opens a set made with the public key" || ko "offline key: $(tail -n2 "$T/out")"
# The other kind of key, when this age knows it (1.3 and later): the image's default is post-quantum.
if age-keygen -pq=false -o "$T/age-classic.key" 2>/dev/null; then
  chmod 600 "$T/age-classic.key"
  sleep 1 # set names have a resolution of one second
  run_backup BACKUP_DESTINATION="$T/pub-classic" BACKUP_AGE_RECIPIENT="$(age-keygen -y "$T/age-classic.key" 2>/dev/null)" >"$T/out" 2>&1 &&
    env BACKUP_DESTINATION="$T/pub-classic" BACKUP_WORK_DIR="$T/run-work" BACKUP_ENCRYPTION_KEY_FILE="$T/age-classic.key" \
      bash "$SCRIPTS/restore.sh" --verify-only >"$T/out" 2>&1 &&
    ok "a classic (X25519) public key works as well" || ko "classic key: $(tail -n3 "$T/out")"
fi
expect_fail "another private key does not open it" env "${penv[@]}" BACKUP_ENCRYPTION_KEY_FILE="$T/age-other.key" bash "$SCRIPTS/restore.sh" --verify-only
[ -z "$(ls -A "$T/run-work")" ] && ok "the one-run key is gone after the backup" || ko "left in the work folder: $(ls -A "$T/run-work")"
grep -rqa 'AGE-SECRET-KEY' "$T/pub" "$T/pub-tf" && ko "a private key was published" || ok "no private key next to the sets"
expect_fail "a malformed BACKUP_AGE_RECIPIENT is refused" run_backup BACKUP_AGE_RECIPIENT=age1short
grep -q 'not an age public key' "$T/out" && ok "recipient error says so" || ko "recipient message: $(tail -n2 "$T/out")"
expect_fail "a private key given as the recipient is refused" run_backup BACKUP_AGE_RECIPIENT="$(grep AGE-SECRET "$T/age.key")"
expect_fail "backup refuses a local BACKUP_DESTINATION when BACKUP_REQUIRE_OFFSITE=1" \
  run_backup BACKUP_AGE_RECIPIENT="$recipient" BACKUP_REQUIRE_OFFSITE=1
grep -q 'BACKUP_OFFSITE_MODE=pull' "$T/out" && ok "off-site error says what to set" || ko "off-site message: $(tail -n2 "$T/out")"
sleep 1 # set names have a resolution of one second
printf 'file-access\nfile-secret\n' >"$T/s3-credentials"
if run_backup BACKUP_AGE_RECIPIENT="$recipient" BACKUP_REQUIRE_OFFSITE=1 BACKUP_OFFSITE_MODE=pull \
  S3_CREDENTIALS_FILE="$T/s3-credentials" >"$T/out" 2>&1; then
  ok "a local destination that another host pulls from passes the guard"
else ko "pull mode: $(tail -n3 "$T/out")"; fi
[ "$(tail -n1 "$T/aws.log")" = 'file-access|file-secret' ] && ok "the object store keys come from S3_CREDENTIALS_FILE" ||
  ko "keys used: $(tail -n1 "$T/aws.log")"
printf 'only-one-line\n' >"$T/s3-credentials"
expect_fail "a credentials file with one line is refused" run_backup BACKUP_AGE_RECIPIENT="$recipient" S3_CREDENTIALS_FILE="$T/s3-credentials"

# --- restore: damaged set and wrong key are refused before anything changes ------------------------------------
S=$T/rdest/20260101T000000Z
mkdir -p "$S"
encrypt_stream "$S/db.dump.age" "$T/age.key" <"$T/plain.bin"
printf 'public.x\t1\n' | encrypt_stream "$S/db-counts.tsv.age" "$T/age.key"
printf '{\n  "components": "db",\n  "encryption": "age"\n}\n' >"$S/MANIFEST.json"
(cd "$S" && sha256sum -- * >SHA256SUMS)
renv=(BACKUP_DESTINATION="$T/rdest" RESTORE_DATABASE_URL=postgresql://nobody@127.0.0.1:1/none)
expect_fail "restore.sh with the wrong age key fails" env "${renv[@]}" BACKUP_ENCRYPTION_KEY_FILE="$T/age-other.key" bash "$SCRIPTS/restore.sh" --verify-only
grep -q 'wrong key or damaged file' "$T/out" && ok "wrong key error says so" || ko "wrong key message: $(tail -n2 "$T/out")"
expect_fail "restore.sh with a GPG key on an age set fails" env "${renv[@]}" BACKUP_ENCRYPTION_KEY_FILE="$T/gpg.pass" bash "$SCRIPTS/restore.sh" --verify-only
echo injected >"$S/extra.age"
expect_fail "restore.sh refuses a file not covered by SHA256SUMS" env "${renv[@]}" BACKUP_ENCRYPTION_KEY_FILE="$T/age.key" bash "$SCRIPTS/restore.sh" --verify-only
grep -q 'not covered by SHA256SUMS' "$T/out" && ok "unlisted file error says so" || ko "unlisted message: $(tail -n2 "$T/out")"
rm -f "$S/extra.age"
flip_byte "$S/db.dump.age" 50 "restore set db.dump.age"
expect_fail "restore.sh refuses a set whose checksum does not match" env "${renv[@]}" BACKUP_ENCRYPTION_KEY_FILE="$T/age.key" bash "$SCRIPTS/restore.sh" --verify-only
grep -q 'checksum mismatch' "$T/out" && ok "checksum error says so" || ko "checksum message: $(tail -n2 "$T/out")"
expect_fail "restore.sh with an empty destination fails" env BACKUP_DESTINATION="$T/none" BACKUP_ENCRYPTION_KEY_FILE="$T/age.key" bash "$SCRIPTS/restore.sh"
expect_fail "restore.sh rejects an unknown argument" env "${renv[@]}" BACKUP_ENCRYPTION_KEY_FILE="$T/age.key" bash "$SCRIPTS/restore.sh" --bogus

echo
echo "scripts.test.sh: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
