#!/usr/bin/env python3
"""Watches Plane and mails when something is wrong, again every few hours while it lasts, and once when it is over.

  watch.py --mode host     on the production host: disks, memory, services, database, cache, age of the last backup
  watch.py --mode outside  on another host: public addresses, certificates, age and checksums of the fetched copies
  --test-mail              send one test alert and stop
  --dry-run                print the checks, send nothing, change nothing

Standard library only, Python 3.9+. Run once a minute by plan-watch.timer. Names, addresses and the mail account are in
the configuration file (README.md), mode 0600, never in this file. Mails name the check, never an address or a secret.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import smtplib
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from calendar import timegm
from dataclasses import dataclass
from email.message import EmailMessage

SET_NAME = re.compile(r"^\d{8}T\d{6}Z$")


@dataclass(frozen=True)
class Check:
    key: str  # stable id, e.g. "disk:/"
    ok: bool
    text: str  # one line for the mail: no secrets, no addresses


# --- when to speak ----------------------------------------------------------------------------------------------------


def decide(state, checks, now, fails_needed, repeat_s):
    """Pure. Returns (new state, firing lines to mail, resolved lines to mail).

    A check alerts after `fails_needed` runs in a row, again every `repeat_s`, and once when it recovers. Checks that no
    longer exist (configuration change) are forgotten.
    """
    new, firing, resolved = {}, [], []
    for check in checks:
        old = state.get(check.key) or {"fails": 0, "alerted_at": None}
        if check.ok:
            if old["alerted_at"] is not None:
                resolved.append(check.text)
            continue
        entry = {"fails": old["fails"] + 1, "alerted_at": old["alerted_at"]}
        due = entry["alerted_at"] is None or now - entry["alerted_at"] >= repeat_s
        if entry["fails"] >= fails_needed and due:
            entry["alerted_at"] = now
            firing.append(check.text)
        new[check.key] = entry
    return new, firing, resolved


def undelivered(old, new):
    """State to keep when the mail could not be sent: failures are counted, nothing is marked as told."""
    kept = {k: dict(v, alerted_at=(old.get(k) or {}).get("alerted_at")) for k, v in new.items()}
    for key, entry in old.items():
        if key not in new and entry["alerted_at"] is not None:
            kept[key] = entry  # the recovery is still to be told
    return kept


# --- rules (pure) -----------------------------------------------------------------------------------------------------


def disk_check(path, used_percent, limit):
    return Check("disk:" + path, used_percent < limit, "Disk %s is %d%% full (limit %d%%)" % (path, used_percent, limit))


def backup_age_check(key, label, newest, now, max_hours):
    if newest is None:
        return Check(key, False, "%s: there is no backup set" % label)
    hours = (now - set_time(newest)) / 3600
    return Check(key, hours <= max_hours, "%s: the newest backup is %d hours old (limit %d)" % (label, hours, max_hours))


def set_time(name):
    return timegm(time.strptime(name, "%Y%m%dT%H%M%SZ"))


def newest_set(folder):
    """Newest complete set (a folder with SHA256SUMS), or None."""
    names = [n for n in os.listdir(folder) if SET_NAME.match(n) and os.path.isfile(os.path.join(folder, n, "SHA256SUMS"))]
    return max(names) if names else None


def sums_match(folder):
    """True when every line of SHA256SUMS matches its file."""
    seen = 0
    with open(os.path.join(folder, "SHA256SUMS"), encoding="utf-8") as sums:
        for line in sums:
            digest, name = line.rstrip("\n").split("  ", 1)
            h = hashlib.sha256()
            with open(os.path.join(folder, os.path.basename(name)), "rb") as f:
                for block in iter(lambda: f.read(1 << 20), b""):
                    h.update(block)
            if h.hexdigest() != digest:
                return False
            seen += 1
    return seen > 0


# --- probes -----------------------------------------------------------------------------------------------------------


def sh(*argv):
    return subprocess.run(argv, check=True, capture_output=True, text=True, timeout=20).stdout


def container(service):
    ids = sh("docker", "ps", "-q", "--filter", "name=^%s" % service).split()
    if not ids:
        raise RuntimeError("no running container")
    return ids[0]


def guarded(key, label, probe):
    """A probe that cannot run is a failed check. The exception text stays out of the mail: it may hold an address."""
    try:
        return probe()
    except Exception as err:  # noqa: BLE001
        return Check(key, False, "%s: the check could not run (%s)" % (label, type(err).__name__))


def host_checks(cfg, now):
    checks = []
    for path in cfg.get("disks", ["/"]):

        def disk(path=path):
            usage = shutil.disk_usage(path)
            # As df: root's reserve is not available to the services.
            return disk_check(path, 100 * usage.used / (usage.used + usage.free), cfg.get("disk_percent", 85))

        checks.append(guarded("disk:" + path, "Disk %s" % path, disk))

    def memory():
        with open("/proc/meminfo", encoding="ascii") as f:
            info = {line.split(":")[0]: int(line.split()[1]) for line in f}
        free, limit = 100 * info["MemAvailable"] / info["MemTotal"], cfg.get("min_memory_percent", 5)
        return Check("memory", free >= limit, "Memory: %d%% available (at least %d%% wanted)" % (free, limit))

    checks.append(guarded("memory", "Memory", memory))

    for service in cfg["services"]:

        def running(service=service):
            rows = [r.split("\t") for r in sh("docker", "service", "ls", "--format", "{{.Name}}\t{{.Replicas}}").splitlines()]
            replicas = [r[1].split()[0] for r in rows if r[0].startswith(service)]
            up = bool(replicas) and all(r.split("/")[0] == r.split("/")[1] and r[0] != "0" for r in replicas)
            sick = sh("docker", "ps", "-q", "--filter", "name=^%s" % service, "--filter", "health=unhealthy").split()
            word = "running" if up and not sick else "unhealthy" if up else "not running"
            return Check("service:" + service, up and not sick, "Service %s is %s" % (service, word))

        checks.append(guarded("service:" + service, "Service %s" % service, running))

    def connections():
        sql = "SELECT count(*), current_setting('max_connections') FROM pg_stat_activity"
        out = sh("docker", "exec", container(cfg["postgres"]), "psql", "-U", "postgres", "-Atc", sql)
        used, most = (int(x) for x in out.strip().split("|"))
        limit = cfg.get("postgres_percent", 80)
        return Check("postgres", 100 * used < limit * most, "Database: %d of %d connections in use" % (used, most))

    checks.append(guarded("postgres", "Database", connections))

    def cache():
        # The password is in the container's own environment (REDISCLI_AUTH).
        out = sh("docker", "exec", container(cfg["valkey"]), "valkey-cli", "info", "memory")
        info = dict(line.split(":", 1) for line in out.splitlines() if ":" in line)
        used, most = int(info["used_memory"]), int(info["maxmemory"])
        limit = cfg.get("valkey_percent", 85)
        ok = most == 0 or 100 * used < limit * most
        return Check("valkey", ok, "Queue memory: %d%% of its limit in use" % (100 * used / most if most else 0))

    checks.append(guarded("valkey", "Queue memory", cache))

    def backup():
        return backup_age_check("backup", "Backups", newest_set(cfg["backups"]), now, cfg.get("backup_max_hours", 36))

    checks.append(guarded("backup", "Backups", backup))

    for unit in cfg.get("units", []):

        def finished(unit=unit):
            result = sh("systemctl", "show", "-p", "Result", "--value", unit).strip()
            return Check("unit:" + unit, result == "success", "Job %s: the last run %s" % (unit, "worked" if result == "success" else "failed"))

        checks.append(guarded("unit:" + unit, "Job %s" % unit, finished))

    if "edge" in cfg and "proxy" in cfg:
        # The edge believes the visitor address only from the proxy's own address, which can change when it restarts.
        def trusted():
            fmt = "{{range .Config.Env}}{{println .}}{{end}}"
            env = sh("docker", "inspect", container(cfg["edge"]), "--format", fmt).splitlines()
            value = next((e.split("=", 1)[1] for e in env if e.startswith("EDGE_TRUSTED_PROXY=")), "")
            fmt = '{{(index .NetworkSettings.Networks "%s").IPAddress}}' % cfg["proxy"]["network"]
            actual = sh("docker", "inspect", cfg["proxy"]["container"], "--format", fmt).strip()
            ok = bool(actual) and value.split("/32")[0] == actual
            return Check("edge-proxy", ok, "Edge: EDGE_TRUSTED_PROXY %s the proxy's address" % ("is" if ok else "is not"))

        checks.append(guarded("edge-proxy", "Edge", trusted))
    return checks


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def http_status(url, timeout):
    opener = urllib.request.build_opener(NoRedirect)
    request = urllib.request.Request(url, headers={"User-Agent": "plan-watch"})
    try:
        with opener.open(request, timeout=timeout) as res:
            res.read(1024)
            return res.status
    except urllib.error.HTTPError as err:
        return err.code


def certificate_days(host, timeout, now):
    context = ssl.create_default_context()
    with socket.create_connection((host, 443), timeout=timeout) as tcp:
        with context.wrap_socket(tcp, server_hostname=host) as tls:
            return (ssl.cert_time_to_seconds(tls.getpeercert()["notAfter"]) - now) / 86400


def outside_checks(cfg, now, verified):
    checks, timeout = [], cfg.get("timeout", 10)
    for name, url in cfg["urls"].items():

        def answers(name=name, url=url):
            status = http_status(url, timeout)
            return Check("url:" + name, status == 200, "%s answers %d" % (name, status))

        checks.append(guarded("url:" + name, name, answers))
    for name, host in cfg.get("certificates", {}).items():

        def certificate(name=name, host=host):
            days, limit = certificate_days(host, timeout, now), cfg.get("certificate_days", 14)
            return Check("tls:" + name, days > limit, "%s: the certificate ends in %d days" % (name, days))

        checks.append(guarded("tls:" + name, "%s: certificate" % name, certificate))
    if "copies" in cfg:

        def age():
            return backup_age_check("copy", "Off-site copy", newest_set(cfg["copies"]), now, cfg.get("backup_max_hours", 36))

        def intact():
            newest = newest_set(cfg["copies"])
            # Hashing takes a while, so a set that was found intact is not read again every minute.
            if newest is not None and verified.get("set") != newest:
                if not sums_match(os.path.join(cfg["copies"], newest)):
                    return Check("copy-sums", False, "Off-site copy: the newest set is damaged")
                verified["set"] = newest
            return Check("copy-sums", newest is not None, "Off-site copy: checksums of the newest set")

        checks += [guarded("copy", "Off-site copy", age), guarded("copy-sums", "Off-site copy", intact)]
    return checks


# --- mail and state ---------------------------------------------------------------------------------------------------


def message(mail, name, firing, resolved):
    msg = EmailMessage()
    what = "%d problem%s" % (len(firing), "" if len(firing) == 1 else "s") if firing else "resolved"
    msg["Subject"] = "[%s] %s" % (name, what)
    msg["From"], msg["To"] = mail["from"], mail["to"]
    lines = (["PROBLEM"] + ["- " + t for t in firing] + [""]) if firing else []
    lines += (["RESOLVED"] + ["- " + t for t in resolved] + [""]) if resolved else []
    msg.set_content("\n".join(lines + [time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime())]))
    return msg


def send(mail, msg):
    with smtplib.SMTP_SSL(mail["host"], int(mail["port"]), timeout=30, context=ssl.create_default_context()) as smtp:
        smtp.login(mail["user"], mail["password"])
        smtp.send_message(msg)


def read_config(path):
    if os.stat(path).st_mode & 0o077:
        sys.exit("plan-watch: the configuration file must be mode 0600")
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def read_state(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, ValueError):
        return {}


def write_state(path, state):
    tmp = path + ".new"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f)
    os.replace(tmp, path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["host", "outside"], required=True)
    parser.add_argument("--config", default="/etc/plan-watch/config.json")
    parser.add_argument("--test-mail", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    cfg = read_config(args.config)
    name = cfg.get("name", "Plane")
    if args.test_mail:
        send(cfg["mail"], message(cfg["mail"], name, ["Test alert, nothing is wrong: %s watcher" % args.mode], []))
        print("test alert sent")
        return 0

    saved = read_state(cfg["state"])
    old, verified, now = saved.get("checks", {}), saved.get("verified", {}), time.time()
    checks = host_checks(cfg, now) if args.mode == "host" else outside_checks(cfg, now, verified)
    failed = [c for c in checks if not c.ok]
    for check in checks if args.dry_run else failed:
        print("%s %s" % ("ok  " if check.ok else "FAIL", check.text))
    if args.dry_run:
        return 1 if failed else 0

    new, firing, resolved = decide(old, checks, now, cfg.get("fails_needed", 2), cfg.get("repeat_seconds", 21600))
    code = 0
    if firing or resolved:
        try:
            send(cfg["mail"], message(cfg["mail"], name, firing, resolved))
            print("mailed: %d firing, %d resolved" % (len(firing), len(resolved)))
        except (OSError, smtplib.SMTPException) as err:
            print("the alert could not be mailed (%s); trying again at the next run" % type(err).__name__, file=sys.stderr)
            new, code = undelivered(old, new), 1
    write_state(cfg["state"], {"checks": new, "verified": verified})
    return code


if __name__ == "__main__":
    sys.exit(main())
