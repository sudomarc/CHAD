"""Integration tests for the native TypeScript Debian package."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUILDER = ROOT / "scripts" / "build_typescript_deb.py"


@unittest.skipUnless(
    all(shutil.which(command) for command in ("bun", "dpkg-deb", "ldd")),
    "Bun and Debian packaging tools are required",
)
class TypeScriptDebianPackageTests(unittest.TestCase):
    def test_builds_and_runs_native_amd64_cli_without_python_dependency(self) -> None:
        version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
        debian_version = version.replace("-", "~", 1)

        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "dist"
            build = subprocess.run(
                [
                    sys.executable,
                    str(BUILDER),
                    "--version",
                    version,
                    "--output",
                    str(output),
                    "--root",
                    str(ROOT),
                ],
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertEqual(
                build.returncode,
                0,
                f"Package build failed:\\n{build.stdout}\\n{build.stderr}",
            )

            package = output / f"chad_{debian_version}_amd64.deb"
            self.assertTrue(package.is_file())

            fields = subprocess.run(
                [
                    "dpkg-deb",
                    "--field",
                    str(package),
                    "Package",
                    "Version",
                    "Architecture",
                    "Depends",
                ],
                check=True,
                capture_output=True,
                text=True,
            ).stdout.splitlines()
            self.assertEqual(
                fields[:3],
                ["Package: chad", f"Version: {debian_version}", "Architecture: amd64"],
            )
            self.assertNotIn("python3", fields[3].lower())

            extracted = Path(temp) / "extracted"
            subprocess.run(
                ["dpkg-deb", "--extract", str(package), str(extracted)],
                check=True,
            )
            executable = extracted / "usr" / "bin" / "chad"
            self.assertTrue(executable.is_file())
            self.assertTrue(executable.stat().st_mode & 0o111)

            version_check = subprocess.run(
                [str(executable), "--version"],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertEqual(version_check.stdout.strip(), f"chad {version}")

            help_check = subprocess.run(
                [str(executable), "--help"],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertIn("Usage:", help_check.stdout)


if __name__ == "__main__":
    unittest.main()
