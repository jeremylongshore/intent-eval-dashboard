#!/usr/bin/env python3
"""Exercise the real encrypted cache and Git staging boundaries with a synthetic secret."""

import os
import secrets
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SELECTOR = "public-sigstore-auth-v1/" + "a" * 64
CANARY = "fixture-operator-only-9161"


class RegenerationState(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.base = Path(self.scratch.name)
        self.repo = self.base / "checkout"
        self.repo.mkdir()
        self.git("init", "-q")
        self.env = dict(os.environ, DASHBOARD_STATE_KEY=secrets.token_hex(32))
        self.archive = self.base / "state.gpg"

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True)

    def state(self, mode, state, check=True):
        return subprocess.run(
            [
                "python3",
                str(ROOT / "scripts/regeneration-state.py"),
                mode,
                SELECTOR,
                str(state),
                str(self.archive),
            ],
            cwd=self.repo,
            env=self.env,
            capture_output=True,
            check=check,
        )

    def test_sealed_recovery_and_rejection(self):
        original = self.base / "original"
        for scope in ["store", "operator"]:
            directory = original / scope / SELECTOR
            directory.mkdir(parents=True)
            (directory / "private").write_text(CANARY)
        self.state("seal", original)
        self.assertNotIn(CANARY.encode(), self.archive.read_bytes())
        restored = self.base / "restored"
        self.state("restore", restored)
        self.assertEqual(
            (restored / "operator" / SELECTOR / "private").read_text(), CANARY
        )
        self.assertEqual(
            (restored / "store" / SELECTOR / "private").read_text(), CANARY
        )
        self.assertNotEqual(
            self.state("restore", self.repo / "unsafe", check=False).returncode, 0
        )
        self.assertFalse((self.repo / "unsafe").exists())
        self.archive.write_bytes(self.archive.read_bytes()[:-24])
        other = self.base / "other"
        self.assertNotEqual(self.state("restore", other, check=False).returncode, 0)
        self.assertFalse(other.exists())

    def test_only_public_files_are_staged(self):
        site = self.repo / "site"
        site.mkdir()
        (site / "index.html").write_text("old public result")
        self.git("add", "site/index.html")
        self.git(
            "-c",
            "user.name=fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "-qm",
            "fixture",
        )
        internal = self.repo / "site-internal"
        internal.mkdir()
        (internal / "hidden.html").write_text(CANARY)
        (site / "index.html").write_text("updated public result")
        approved = site / "results" / "iec" / ("sha256-" + "a" * 64) / "index.html"
        approved.parent.mkdir(parents=True)
        approved.write_text("public signed result")
        self.stage()
        self.assertCountEqual(
            self.git("diff", "--cached", "--name-only").splitlines(),
            ["site/index.html", str(approved.relative_to(self.repo))],
        )
        self.assertNotIn(CANARY, self.git("diff", "--cached"))
        self.git("restore", "--staged", ".")
        surprise = site / "unexpected.html"
        surprise.write_text(CANARY)
        self.assertNotEqual(self.stage(check=False).returncode, 0)
        self.assertFalse(self.git("diff", "--cached", "--name-only"))
        surprise.unlink()
        self.git("add", "site-internal/hidden.html")
        self.assertNotEqual(self.stage(check=False).returncode, 0)

    def stage(self, check=True):
        return subprocess.run(
            ["node", str(ROOT / "scripts/stage-public-refresh.mjs")],
            cwd=self.repo,
            capture_output=True,
            check=check,
        )


if __name__ == "__main__":
    unittest.main()
