# Backup/restore runner: PostgreSQL 16 client tools (same major as the server), age, GnuPG, the AWS CLI.
# Entrypoints: /opt/plan-backup/backup.sh (default) and /opt/plan-backup/restore.sh. Configuration by environment
# (see README.md). Build: docker build -t plan-backup infrastructure/backup
FROM postgres:16-alpine@sha256:38fc304aa5b136f221507ef048367b45c83eb46f171b72bb944de128966a79d6

# apk upgrade picks up Alpine security fixes released after the pinned base digest (image scan gate).
RUN apk upgrade --no-cache \
  && apk add --no-cache bash coreutils findutils tar age gnupg aws-cli util-linux-misc diffutils
# The base image ships gosu (a Go binary, flagged by the image scan) only for its own server entrypoint, which this
# image never runs (ENTRYPOINT is reset below). Both are removed: this image runs as postgres (uid 70) from the start.
RUN rm -f /usr/local/bin/gosu /usr/local/bin/docker-entrypoint.sh /docker-entrypoint.sh \
  && command -v setpriv >/dev/null

COPY lib.sh backup.sh restore.sh serve.sh /opt/plan-backup/
RUN chmod 755 /opt/plan-backup/backup.sh /opt/plan-backup/restore.sh /opt/plan-backup/serve.sh

# Mount points, owned by the user of the image so that new volumes inherit it. /requests is shared with the release
# image through group 10070. An existing volume written by root is handed over once: chown -R 70:70 (docs/deployment.md).
RUN addgroup -g 10070 planbackup && addgroup postgres planbackup \
  && install -d -o postgres -g postgres -m 755 /textfile \
  && install -d -o postgres -g postgres -m 700 /backups /staging \
  && install -d -o postgres -g planbackup -m 2770 /requests

ENV BACKUP_TEXTFILE_DIR=/textfile BACKUP_WORK_DIR=/staging
USER postgres
WORKDIR /opt/plan-backup
ENTRYPOINT []
CMD ["/opt/plan-backup/backup.sh"]
