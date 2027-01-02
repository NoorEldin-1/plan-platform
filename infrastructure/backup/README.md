# PLAN backup and recovery

`backup.sh` and `restore.sh` back up and restore everything PLAN cannot rebuild:

| Component  | What                                                 | How                                         |
| ---------- | ---------------------------------------------------- | ------------------------------------------- |
| `db`       | application database (incl. outbox, publishing jobs) | `pg_dump` custom format + per-table counts  |
| `identity` | Keycloak database (realm, users, credentials)        | `pg_dump` custom format + per-table counts  |
| `objects`  | object storage bucket (uploaded files)               | full copy (`sync`) or key list (`manifest`) |

Queues in Valkey are not backed up: every job's source of truth is in PostgreSQL (outbox events, publishing
jobs, automation timers and runs), and the worker rebuilds its queues from there after a restart. The recovery drill proves it.

## Configuration (environment)

| Variable                                                        | Meaning                                                                    |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `BACKUP_DESTINATION`                                            | absolute directory, or `s3://bucket/prefix`                                |
| `BACKUP_AGE_RECIPIENT`                                          | age public key (`age-keygen -y key`): preferred, the host cannot open its own sets |
| `BACKUP_ENCRYPTION_KEY_FILE`                                    | instead of it: age identity (`age-keygen -o key`) or a GPG passphrase file (>= 32 chars). Always needed to restore |
| `BACKUP_REQUIRE_OFFSITE` `BACKUP_OFFSITE_MODE`                  | `1` refuses a local destination, unless the mode is `pull` (another host fetches the sets) |
| `S3_CREDENTIALS_FILE`                                           | file with two lines (access key, secret key) instead of `S3_ACCESS_KEY` / `S3_SECRET_KEY` |
| `BACKUP_WORK_DIR`                                               | temporary space for the copied objects (`/staging` in the image); never inside the destination |
| `BACKUP_RETENTION_DAYS`                                         | sets older than this many days are deleted; the newest set is always kept  |
| `BACKUP_COMPONENTS`                                             | default `db,identity,objects`                                              |
| `BACKUP_DATABASE_URL`                                           | PLAN database, as a superuser or a `BYPASSRLS` role (see below)            |
| `KEYCLOAK_DATABASE_URL`                                         | Keycloak's database                                                        |
| `S3_ENDPOINT` `S3_BUCKET` `S3_ACCESS_KEY` `S3_SECRET_KEY` `S3_REGION` | the application bucket (same values as the API/worker)               |
| `BACKUP_OBJECTS_MODE`                                           | `sync` (default, copies every object) or `manifest` (keys/sizes/ETags)     |
| `BACKUP_S3_ENDPOINT` `BACKUP_S3_ACCESS_KEY` `BACKUP_S3_SECRET_KEY` `BACKUP_S3_REGION` | S3 destination credentials (fall back to `AWS_*`)  |
| `BACKUP_TEXTFILE_DIR`                                           | node-exporter textfile directory (default `/var/lib/node_exporter/textfile_collector`, `/textfile` in the image) |
| `RESTORE_DATABASE_URL` `RESTORE_KEYCLOAK_DATABASE_URL`          | restore targets (default: the backup URLs)                                 |
| `RESTORE_VERIFY_OBJECTS`                                        | `full` (default: download again and compare SHA-256) or `count`            |

The image (`docker build -t plan-backup infrastructure/backup`) has the PostgreSQL 16 client, age, GnuPG and the
AWS CLI; `backup.sh` is its default command. Schedule it daily (cron, systemd timer or the compose `backup`
profile) and mount the textfile directory that node-exporter reads.

The database role must read every row through row-level security (FORCE RLS applies even to the owner). Use the
bootstrap superuser, or a dedicated role:

```sql
CREATE ROLE plan_backup LOGIN PASSWORD '...' BYPASSRLS;
GRANT pg_read_all_data TO plan_backup;
GRANT CONNECT ON DATABASE plan TO plan_backup;
```

## What a backup set contains

`<destination>/<YYYYMMDDTHHMMSSZ>/`: `db.dump.age`, `db-counts.tsv.age`, `identity.dump.age`,
`identity-counts.tsv.age`, `objects.tar.age`, `objects-manifest.tsv.age` (`.gpg` with a GPG key), a plain
`MANIFEST.json` (components, encryption method, migration head, no data) and `SHA256SUMS` over all of them.

- Encrypted at rest: every artifact is encrypted while it is produced, plaintext never reaches the destination.
- In transit: use an `https://` S3 endpoint and `sslmode=require` in the database URLs on real deployments.
- Consistent per component: each dump and its row counts come from one exported snapshot. The components are
  captured one after another (db, then identity, then objects), so they are seconds apart: a user or membership
  created in that window can exist in one database and not the other, and objects newer than the database dump
  are harmless orphans. Run the backup in a quiet hour, or accept that skew (recovery point = the db snapshot).
- Refuses bad sources: an incomplete row count, a database without PLAN migrations or without organizations
  (`BACKUP_ALLOW_EMPTY=1` for a fresh install), a Keycloak database without a realm, an S3 listing error, or a
  role that row-level security would filter all fail the backup. A failed backup writes no metric and prunes
  nothing.
- No secrets on command lines: database URLs are split into `PG*` variables and a private `PGPASSFILE` (mode 600,
  deleted on exit); S3 keys reach the AWS CLI through its environment only. URLs may carry `?sslmode=require`.
- Self-checked: before publishing, every artifact is decrypted and every dump is read back.
- Atomic: a set appears only when complete (local: rename; S3: `SHA256SUMS` is uploaded last). Sets without
  `SHA256SUMS` are ignored by restore and retention.
- Metric: on success `backup_last_success.prom` gets `plan_backup_last_success_timestamp_seconds`; the
  `PlanBackupTooOld` / `PlanBackupNeverRan` alerts fire when it is older than 36 hours or missing.

With `BACKUP_AGE_RECIPIENT` and no key file, each run makes an identity of its own, encrypts to both, checks the set
with its own identity and forgets it. Only the offline private key opens the set afterwards.

The image runs as `postgres` (uid 70) and needs no capability. Files it reads (key file, credentials file) must belong
to that uid; a volume written by an older, root image is handed over once with `chown -R 70:70`. The object store
identity of the backup only needs to read and list the bucket (SeaweedFS actions `Read:<bucket>`, `List:<bucket>`);
`restore.sh` needs one that can write, given to it for that run only.

The key file must be mode 600 or 400. Keep the key file OUTSIDE the backup destination (password manager or secret store, plus an offline copy). Without
it no backup can be restored. Key files readable by the group or other users are refused.

## Restore order

1. **Bootstrap** an empty PostgreSQL with the roles (`infrastructure/postgres/init/01-roles-and-db.sql` or the
   production equivalent) and an empty Keycloak database owned by Keycloak's role; create the empty bucket.
   Keep Keycloak, the API and the worker stopped.
2. `restore.sh --verify-only` (optional): fetches the set, checks `SHA256SUMS`, decrypts everything; changes nothing.
3. `restore.sh` (latest set, or `--set <name>`). In order: **identity -> db -> objects -> verify**. A wrong key, a
   damaged set, a file not covered by `SHA256SUMS`, a missing role, an unreachable or non-empty target (database
   or bucket) all stop it in a preflight before anything is written; each database restore is one transaction; row counts are
   compared with the backup's; objects are uploaded and read back against their SHA-256 manifest. Non-empty
   targets are refused unless `--force`.
4. Start **Keycloak**, then run `pnpm db:migrate` (no-op when the set is at the current migration head; upgrades an
   older set), then start the **API** and the **worker**. Pending outbox events, due publishing jobs and automation timers resume and
   complete after the restore (idempotency keys and claim tokens live in the restored database).
   "Exactly once" holds for work that had not started, or had been claimed but not yet sent, at backup time.
   Limits: an e-mail sent but not yet marked dispatched when the snapshot was taken is sent again (SMTP has no
   idempotency key); a provider send cut off mid-way is recovered through the attempt ledger and may go to
   manual reconciliation (the post is never published twice by the worker, but an operator may have to confirm it).
5. Check: sign-in, a file download, the admin audit log, and the worker's `/ready`.

## Targets (pending owner decision R8)

Proposed defaults: **RPO 24 hours** (one daily backup; the backup-age alert fires after 36 hours) and **RTO 2
hours** (bootstrap + restore + start for the representative dataset). The owner confirms or replaces them (R8); the
CI drill asserts the procedure end to end on every change.

## Verification

CI job `recovery` (GitHub-hosted runner only; never a real server):

- `tests/recovery/scripts.test.sh`: age and GPG round trips, wrong-key and damaged-set failures, key-file checks,
  retention, the metric file, argument checks; on the runner and inside the image. `shellcheck` on all scripts.
- `tests/recovery/drill.mjs`: real stack, real data (uploaded file, approved post with a publishing job), worker
  stopped with pending outbox events, a due publishing job, a publishing job claimed mid-send and a due automation timer; backup to a directory and to S3; every PLAN
  container and volume destroyed; wrong-key restore refused; restore; every table identical; sign-in, download,
  each pending job done exactly once (within the limits above), also after a worker restart.
- `tests/recovery/upgrade-drill.mjs`: a database from the previous release tag is backed up, restored and migrated
  to head without losing rows.
