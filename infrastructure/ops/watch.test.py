"""python3 infrastructure/ops/watch.test.py (CI job `monitoring`)."""
import contextlib
import hashlib
import io
import json
import os
import smtplib
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import watch  # noqa: E402
from watch import Check, decide  # noqa: E402

BAD = Check("disk:/", False, "Disk / is 91% full (limit 85%)")
GOOD = Check("disk:/", True, "Disk / is 60% full (limit 85%)")
HOUR = 3600


def name_at(t):
    return time.strftime("%Y%m%dT%H%M%SZ", time.gmtime(t))


class Decide(unittest.TestCase):
    def run_all(self, checks, step=60):
        state, out = {}, []
        for i, check in enumerate(checks):
            state, firing, resolved = decide(state, [check], i * step, 2, 6 * HOUR)
            out.append((len(firing), len(resolved)))
        return out

    def test_silent_on_the_first_failure_alerts_on_the_second(self):
        self.assertEqual(self.run_all([BAD, BAD]), [(0, 0), (1, 0)])

    def test_one_failure_between_good_runs_says_nothing(self):
        self.assertEqual(self.run_all([BAD, GOOD, BAD, GOOD]), [(0, 0)] * 4)

    def test_repeats_only_after_the_interval(self):
        sent = [f for f, _ in self.run_all([BAD] * 13, step=HOUR)]
        self.assertEqual([i for i, f in enumerate(sent) if f], [1, 7])

    def test_one_recovery(self):
        self.assertEqual(self.run_all([BAD, BAD, GOOD, GOOD]), [(0, 0), (1, 0), (0, 1), (0, 0)])

    def test_a_mail_that_failed_is_sent_again(self):
        first, _, _ = decide({}, [BAD], 0, 2, HOUR)
        second, firing, _ = decide(first, [BAD], 60, 2, HOUR)
        self.assertEqual(len(firing), 1)
        kept = watch.undelivered(first, second)
        _, firing, _ = decide(kept, [BAD], 120, 2, HOUR)
        self.assertEqual(len(firing), 1)
        # The same for a recovery.
        good, _, resolved = decide(second, [GOOD], 120, 2, HOUR)
        self.assertEqual(len(resolved), 1)
        _, _, resolved = decide(watch.undelivered(second, good), [GOOD], 180, 2, HOUR)
        self.assertEqual(len(resolved), 1)


class Rules(unittest.TestCase):
    def test_disk_84_passes_and_85_fails(self):
        self.assertTrue(watch.disk_check("/", 84, 85).ok)
        self.assertFalse(watch.disk_check("/", 85, 85).ok)

    def test_a_37_hour_old_set_fails(self):
        now = 1_800_000_000
        self.assertTrue(watch.backup_age_check("b", "Backups", name_at(now - 35 * HOUR), now, 36).ok)
        self.assertFalse(watch.backup_age_check("b", "Backups", name_at(now - 37 * HOUR), now, 36).ok)
        self.assertFalse(watch.backup_age_check("b", "Backups", None, now, 36).ok)

    def test_newest_set_ignores_unfinished_ones_and_sums_are_checked(self):
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(os.path.join(tmp, "20270101T020000Z"))
            os.makedirs(os.path.join(tmp, "20270102T020000Z"))  # no SHA256SUMS: not finished
            done = os.path.join(tmp, "20270101T020000Z")
            with open(os.path.join(done, "db.dump.age"), "wb") as f:
                f.write(b"data")
            with open(os.path.join(done, "SHA256SUMS"), "w", encoding="utf-8") as f:
                f.write("%s  db.dump.age\n" % hashlib.sha256(b"data").hexdigest())
            self.assertEqual(watch.newest_set(tmp), "20270101T020000Z")
            self.assertTrue(watch.sums_match(done))
            with open(os.path.join(done, "db.dump.age"), "wb") as f:
                f.write(b"dama")
            self.assertFalse(watch.sums_match(done))

    def test_a_job_whose_last_run_failed(self):
        cfg = {"disks": [], "services": [], "postgres": "p", "valkey": "v", "backups": "/none", "units": ["a.service", "b.service"]}
        answers = {"a.service": "success\n", "b.service": "exit-code\n"}

        def fake(*argv):
            if argv[0] == "systemctl":
                return answers[argv[-1]]
            raise RuntimeError("not here")

        with mock.patch.object(watch, "sh", fake):
            ok = {c.key: c.ok for c in watch.host_checks(cfg, 0)}
        self.assertEqual((ok["unit:a.service"], ok["unit:b.service"]), (True, False))

    def test_a_probe_that_breaks_is_a_failed_check_without_details(self):
        def probe():
            raise RuntimeError("connect to 192.0.2.1 with password hunter2")

        check = watch.guarded("x", "Database", probe)
        self.assertFalse(check.ok)
        self.assertNotIn("hunter2", check.text)
        self.assertNotIn("192.0.2.1", check.text)


class Run(unittest.TestCase):
    """The whole program with the network replaced: two bad runs, one mail, and the password in none of the output."""

    def test_end_to_end(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = os.path.join(tmp, "config.json")
            with open(config, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "name": "Plane test",
                        "state": os.path.join(tmp, "state.json"),
                        "urls": {"Web": "https://192.0.2.1/"},
                        "mail": {"host": "smtp.invalid", "port": 465, "user": "u", "password": "s3cr3t-word", "from": "a@example.test", "to": "b@example.test"},
                    },
                    f,
                )
            os.chmod(config, 0o600)
            out, sent = io.StringIO(), []
            argv = ["watch.py", "--mode", "outside", "--config", config]
            with mock.patch.object(sys, "argv", argv), contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
                with mock.patch.object(watch, "http_status", side_effect=[500, 500, 500, 200]):
                    with mock.patch.object(watch.smtplib, "SMTP_SSL") as smtp:
                        box = smtp.return_value.__enter__.return_value
                        box.send_message.side_effect = lambda m: sent.append(m.as_string())
                        self.assertEqual(watch.main(), 0)
                        self.assertEqual(sent, [])
                        box.login.side_effect = smtplib.SMTPAuthenticationError(535, b"no s3cr3t-word")
                        self.assertEqual(watch.main(), 1)
                        box.login.side_effect = None
                        self.assertEqual(watch.main(), 0)
                        self.assertEqual(len(sent), 1)
                        self.assertIn("Web answers 500", sent[0])
                        self.assertEqual(watch.main(), 0)
                        self.assertEqual(len(sent), 2)
                        self.assertIn("RESOLVED", sent[1])
            for text in sent + [out.getvalue()]:
                self.assertNotIn("s3cr3t-word", text)
                self.assertNotIn("192.0.2.1", text)

    def test_a_configuration_others_can_read_is_refused(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json") as f:
            f.write("{}")
            f.flush()
            os.chmod(f.name, 0o644)
            with self.assertRaises(SystemExit):
                watch.read_config(f.name)


if __name__ == "__main__":
    unittest.main()
