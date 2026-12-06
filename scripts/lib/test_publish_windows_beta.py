"""Run on Linux with python3 -B -m unittest test_publish_windows_beta in scripts/lib."""

import hashlib
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from publish_windows_beta import publish


class WindowsBetaFeedTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.feed = Path(tmp.name) / "www"
        self.uploads = Path(tmp.name) / "uploads"

    def upload(self, version, contents):
        folder = self.uploads / version
        folder.mkdir(parents=True, exist_ok=True)
        exe = f"890-Agent-{version}-x64.exe"
        assets = [(exe, contents), (exe + ".blockmap", b"blocks" + contents),
                  ("latest.yml", f"version: {version}".encode())]
        for name, data in assets:
            (folder / name).write_bytes(data)
        return [hashlib.sha512(data).hexdigest() for _, data in assets]

    def apply(self, action, version, hashes):
        publish(action, version, hashes, self.feed, self.uploads)

    def test_retry_and_atomic_switch(self):
        first, next_version = "0.1.13-dev.2", "0.1.13-dev.10"
        hashes = self.upload(first, b"MZ-first")
        self.apply("stage", first, hashes)
        self.assertFalse((self.feed / "latest.yml").exists())
        self.apply("stage", first, hashes)
        self.apply("activate", first, hashes)
        self.apply("activate", first, hashes)
        next_hashes = self.upload(next_version, b"MZ-next")
        self.apply("stage", next_version, next_hashes)
        self.assertEqual((self.feed / "download.exe").read_bytes(), b"MZ-first")
        self.apply("activate", next_version, next_hashes)
        self.assertEqual((self.feed / "download.exe").read_bytes(), b"MZ-next")
        self.assertEqual((self.feed / "latest.yml").read_text(), f"version: {next_version}")
        self.assertEqual((self.feed / "download.exe").stat().st_mode & 0o777, 0o644)
        with self.assertRaisesRegex(ValueError, "downgrade"):
            self.apply("activate", first, hashes)

    def test_mirror_requires_staged_files_and_does_not_activate(self):
        first, second = "0.1.13-dev.4", "0.1.13-dev.5"
        previous = self.upload(first, b"MZ-first")
        self.apply("stage", first, previous)
        self.apply("activate", first, previous)
        candidate = self.upload(second, b"MZ-next")
        with self.assertRaisesRegex(ValueError, "Missing staged asset"):
            self.apply("mirror", second, candidate)
        self.apply("stage", second, candidate)
        self.apply("mirror", second, candidate)
        self.assertTrue((self.feed / ".releases" / second / ".shanghai").is_file())
        self.assertFalse((self.feed / ".current" / ".shanghai").exists())
        self.assertEqual((self.feed / "download.exe").read_bytes(), b"MZ-first")
        self.apply("activate", second, candidate)
        self.assertTrue((self.feed / ".current" / ".shanghai").is_file())

    def test_rejects_bad_upload_and_replacement(self):
        version = "0.1.14"
        hashes = self.upload(version, b"MZ-original")
        with self.assertRaisesRegex(ValueError, "SHA-512 mismatch"):
            self.apply("stage", version, ["0" * 128, *hashes[1:]])
        self.apply("stage", version, hashes)
        self.apply("activate", version, hashes)
        replacement = self.upload(version, b"MZ-replacement")
        with self.assertRaisesRegex(ValueError, "asset differs"):
            self.apply("stage", version, replacement)
        self.assertEqual((self.feed / "download.exe").read_bytes(), b"MZ-original")
