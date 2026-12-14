"""Tests for installation-site rendering from the canonical TypeScript version."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RENDERER = ROOT / "scripts" / "render_site.py"


class InstallationSiteTests(unittest.TestCase):
    def render(self, output: Path, apt_enabled: str = "true") -> str:
        subprocess.run(
            [
                sys.executable, str(RENDERER),
                "--version", "0.2.0-dev",
                "--apt-enabled", apt_enabled,
                "--output", str(output),
                "--root", str(ROOT),
            ],
            check=True,
            capture_output=True,
            text=True,
        )
        return (output / "index.html").read_text(encoding="utf-8")

    def test_renders_canonical_version_and_architecture_downloads(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "public"
            downloads = output / "downloads"
            downloads.mkdir(parents=True)
            (downloads / "chad_0.2.0~dev_amd64.deb").write_bytes(b"amd64")
            (downloads / "chad_0.2.0~dev_arm64.deb").write_bytes(b"arm64")
            rendered = self.render(output)
            self.assertIn('const CHAD_VERSION = "0.2.0-dev";', rendered)
            self.assertIn("chad_0.2.0~dev_amd64.deb", rendered)
            self.assertIn("chad_0.2.0~dev_arm64.deb", rendered)
            self.assertIn("const aptEnabled = true;", rendered)
            self.assertIn("const packageAvailable = true;", rendered)
            self.assertNotIn("__CHAD_", rendered)
            self.assertIn("sudo apt install chad", rendered)
            self.assertIn("https://sudomarc.github.io/CHAD/", rendered)
            self.assertNotIn("Guide d'installation Debian, Ubuntu et Python", rendered)

    def test_downloads_remain_hidden_when_an_architecture_is_missing(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "public"
            downloads = output / "downloads"
            downloads.mkdir(parents=True)
            (downloads / "chad_0.2.0~dev_amd64.deb").write_bytes(b"amd64")
            rendered = self.render(output, apt_enabled="false")
            self.assertIn("const packageAvailable = false;", rendered)

    def test_rejects_version_drift_from_package_json(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            result = subprocess.run(
                [
                    sys.executable, str(RENDERER),
                    "--version", "0.1.3",
                    "--apt-enabled", "false",
                    "--output", temp,
                    "--root", str(ROOT),
                ],
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("differs from package.json", result.stderr)


if __name__ == "__main__":
    unittest.main()
