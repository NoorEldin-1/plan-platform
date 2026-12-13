# Backup/restore runner: PostgreSQL 16 client tools (same major as the server), age, GnuPG, the AWS CLI.
# Entrypoints: /opt/plan-backup/backup.sh (default) and /opt/plan-backup/restore.sh. Configuration by environment
# (see README.md). Build: docker build -t plan-backup infrastructure/backup
FROM postgres:16-alpine

RUN apk add --no-cache bash coreutils findutils tar age gnupg aws-cli util-linux-misc diffutils

COPY lib.sh backup.sh restore.sh /opt/plan-backup/
RUN chmod 755 /opt/plan-backup/backup.sh /opt/plan-backup/restore.sh

ENV BACKUP_TEXTFILE_DIR=/textfile
WORKDIR /opt/plan-backup
ENTRYPOINT []
CMD ["/opt/plan-backup/backup.sh"]
