# Watching Plane and keeping backups elsewhere

Two small jobs for an installation without the `monitoring` profile. Both need nothing but Python 3.9+, rsync and
systemd. Real names, addresses and accounts are only in the configuration files on the hosts.

| Host | Job | What it does |
|---|---|---|
| production | `plan-watch` in mode `host` | every minute: disks (85 %), memory (5 % left), every service, database connections (80 %), queue memory (85 %), age of the newest backup (36 h), and that the edge trusts the proxy's present address |
| another one | `plan-watch` in mode `outside` | every minute: public addresses answer 200, certificates have more than 14 days, the newest fetched backup is younger than 36 h and its checksums match |
| another one | `plan-offsite-pull` | every hour: fetches new backup sets, checks them, keeps 30 days and always the newest 7 |

A check must fail twice in a row before a mail goes out. It is repeated every 6 hours while it lasts, and one mail says
when it is over. A mail that cannot be sent is tried again at the next run. The two watchers cover each other: when the
production host is down, the outside one speaks.

## Installing the watcher

```sh
install -d -m 755 /opt/plan-watch && install -d -m 700 /etc/plan-watch
install -m 755 watch.py plan-offsite-pull.sh /opt/plan-watch/
install -m 644 plan-watch.service plan-watch.timer /etc/systemd/system/
echo PLAN_WATCH_MODE=host > /etc/plan-watch/mode        # or outside
$EDITOR /etc/plan-watch/config.json && chmod 600 /etc/plan-watch/config.json
python3 /opt/plan-watch/watch.py --mode host --dry-run    # prints every check
python3 /opt/plan-watch/watch.py --mode host --test-mail  # one test alert
systemctl daemon-reload && systemctl enable --now plan-watch.timer
```

`config.json`, mode 0600. Both modes: `name`, `state` (`/var/lib/plan-watch/state.json`), `mail` (`host`, `port` for
SMTP over TLS, `user`, `password`, `from`, `to`), optional `fails_needed` and `repeat_seconds`.

- `host`: `disks` (list of paths), `services` (service name prefixes), `postgres` and `valkey` (the same, one each),
  `backups` (folder of the sets), optional `units` (systemd jobs whose last run must have worked, for example
  `plan-sync-logins.service`), optional `edge` (service prefix) with `proxy` (`container`, `network`).
- `outside`: `urls` and `certificates` (label to address or host name; the label appears in the mail), `copies` (folder).

## Fetching the backups

On the production host, one line in `authorized_keys` of a user that can read the backups volume. The key can list and
read that one folder, and nothing else:

```
command="rrsync -ro <folder of the backup sets>",restrict,from="<address of the other host>" ssh-ed25519 ...
```

On the other host: a key of its own, `/etc/plan-offsite/config` (mode 0600, variables in `plan-offsite-pull.sh`), then
enable `plan-offsite-pull.timer`. The sets are encrypted for a key that is on neither host. The production host has no
access to the copies, so losing it, or somebody breaking into it, does not touch them.

## Logins disabled at the identity provider

A disabled login can no longer sign in or refresh a session, but a personal access token never passes the identity
provider. `plan-sync-logins` (production host, every 5 minutes) reads which logins of the realm are disabled or deleted
and records it in Plane; such a person's tokens and connected apps are refused from then on. So: **a login disabled in
Keycloak takes effect everywhere within 5 minutes.** Enabling it again gives the tokens back.

```sh
install -m 755 sync-disabled-logins.sh /opt/plan-watch/ && install -m 644 sync-disabled-logins.sql /opt/plan-watch/
install -d -m 700 /etc/plan-sync-logins && $EDITOR /etc/plan-sync-logins/config     # variables: head of the script
set -a; . /etc/plan-sync-logins/config; set +a
/opt/plan-watch/sync-disabled-logins.sh --dry-run                                   # counts only, changes nothing
install -m 644 plan-sync-logins.service plan-sync-logins.timer /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now plan-sync-logins.timer
```

It refuses an empty list of logins and more than `SYNC_MAX_NEW` (3) newly disabled ones at once; raise the number for
one run when that many people really leave together.
