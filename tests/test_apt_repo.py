"""Integration tests for a signed, architecture-specific APT repository."""

from __future__ import annotations

import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEB_BUILDER = ROOT / "scripts" / "build_deb.py"
APT_BUILDER = ROOT / "scripts" / "build_apt_repo.py"


def fake_elf(machine: int) -> bytes:
    header = bytearray(64)
    header[:4] = bytes((0x7F, 0x45, 0x4C, 0x46))
    header[4] = 2
    header[5] = 1
    header[6] = 1
    header[16:18] = struct.pack("<H", 2)
    header[18:20] = struct.pack("<H", machine)
    header[20:24] = struct.pack("<I", 1)
    return bytes(header)


@unittest.skipUnless(
    all(shutil.which(command) for command in ("dpkg-deb", "dpkg-scanpackages", "gpg")),
    "dpkg and GnuPG packaging tools are required",
)
class AptRepositoryTests(unittest.TestCase):
    def test_builds_and_verifies_amd64_and_arm64_indexes(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            gpg_home = root / "test-gnupg"
            gpg_home.mkdir(mode=0o700)
            key_parameters = (
                "Key-Type: RSA\n"
                "Key-Length: 2048\n"
                "Key-Usage: sign\n"
                "Name-Real: CHAD CI Test Key\n"
                "Name-Email: chad-ci@example.invalid\n"
                "Expire-Date: 0\n"
                "%no-protection\n"
                "%commit\n"
            )
            subprocess.run(
                ["gpg", "--batch", "--homedir", str(gpg_home), "--generate-key"],
                input=key_parameters,
                check=True,
                capture_output=True,
                text=True,
            )
            private_key = subprocess.run(
                [
                    "gpg", "--batch", "--homedir", str(gpg_home),
                    "--armor", "--export-secret-keys",
                ],
                check=True,
                capture_output=True,
                text=True,
            ).stdout
            self.assertIn("BEGIN PGP PRIVATE KEY BLOCK", private_key)

            packages = []
            for architecture, machine in (("amd64", 62), ("arm64", 183)):
                binary = root / f"chad-{architecture}"
                binary.write_bytes(fake_elf(machine))
                binary.chmod(0o755)
                subprocess.run(
                    [
                        sys.executable, str(DEB_BUILDER),
                        "--binary", str(binary),
                        "--architecture", architecture,
                        "--output", str(root / "downloads"),
                        "--root", str(ROOT),
                    ],
                    check=True,
                    capture_output=True,
                    text=True,
                )
                packages.append(root / "downloads" / f"chad_0.2.0~dev_{architecture}.deb")

            output = root / "public"
            env = dict(os.environ)
            env["CHAD_APT_GPG_PRIVATE_KEY"] = private_key
            subprocess.run(
                [
                    sys.executable, str(APT_BUILDER),
                    "--package", str(packages[0]),
                    "--package", str(packages[1]),
                    "--version", "0.2.0~dev",
                    "--output", str(output),
                ],
                env=env,
                check=True,
                capture_output=True,
                text=True,
            )

            repo = output / "apt"
            release = (repo / "dists/stable/Release").read_text(encoding="utf-8")
            self.assertIn("Architectures: amd64 arm64\n", release)
            self.assertNotIn("i386", release)
            for architecture in ("amd64", "arm64"):
                with self.subTest(architecture=architecture):
                    index_dir = repo / "dists" / "stable" / "main" / f"binary-{architecture}"
                    index = (index_dir / "Packages").read_text(encoding="utf-8")
                    self.assertIn("Package: chad", index)
                    self.assertIn("Version: 0.2.0~dev", index)
                    self.assertIn(f"Architecture: {architecture}", index)
                    self.assertIn(
                        f"Filename: pool/main/c/chad/chad_0.2.0~dev_{architecture}.deb",
                        index,
                    )
                    self.assertTrue((index_dir / "Packages.gz").is_file())

            release_hashes = release.split("SHA256:\n", 1)[1].splitlines()
            indexed_paths = {
                line.split()[-1] for line in release_hashes if line.strip()
            }
            self.assertEqual(
                indexed_paths,
                {
                    f"main/binary-{architecture}/{index_name}"
                    for architecture in ("amd64", "arm64")
                    for index_name in ("Packages", "Packages.gz")
                },
            )
            self.assertTrue((repo / "dists/stable/Release.gpg").is_file())
            self.assertTrue((repo / "dists/stable/InRelease").is_file())
            self.assertIn(
                "BEGIN PGP PUBLIC KEY BLOCK",
                (repo / "KEY.asc").read_text(encoding="ascii"),
            )


if __name__ == "__main__":
    unittest.main()
