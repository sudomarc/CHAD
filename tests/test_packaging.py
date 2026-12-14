"""Regression tests for native TypeScript Debian packages."""

from __future__ import annotations

import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUILDER = ROOT / "scripts" / "build_deb.py"


def fake_elf(machine: int) -> bytes:
    header = bytearray(64)
    header[:4] = bytes((0x7F, 0x45, 0x4C, 0x46))
    header[4] = 2  # ELFCLASS64
    header[5] = 1  # little endian
    header[6] = 1  # ELF version
    header[16:18] = struct.pack("<H", 2)  # executable
    header[18:20] = struct.pack("<H", machine)
    header[20:24] = struct.pack("<I", 1)
    return bytes(header)


@unittest.skipUnless(shutil.which("dpkg-deb"), "dpkg-deb is required for package tests")
class DebianPackageTests(unittest.TestCase):
    def build(self, root: Path, architecture: str, machine: int) -> Path:
        binary = root / f"chad-{architecture}"
        binary.write_bytes(fake_elf(machine))
        binary.chmod(0o755)
        output = root / "dist"
        result = subprocess.run(
            [
                sys.executable, str(BUILDER),
                "--binary", str(binary),
                "--architecture", architecture,
                "--output", str(output),
                "--root", str(ROOT),
            ],
            check=False,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, f"{result.stdout}\n{result.stderr}")
        return output / f"chad_0.2.0~dev_{architecture}.deb"

    def test_builds_native_amd64_and_arm64_packages_without_python_payload(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for architecture, machine in (("amd64", 62), ("arm64", 183)):
                with self.subTest(architecture=architecture):
                    package = self.build(root, architecture, machine)
                    self.assertTrue(package.is_file())
                    metadata = subprocess.run(
                        [
                            "dpkg-deb", "--field", str(package),
                            "Package", "Version", "Architecture", "Depends",
                        ],
                        check=True,
                        capture_output=True,
                        text=True,
                    ).stdout.splitlines()
                    self.assertEqual(metadata[:3], [
                        "Package: chad",
                        "Version: 0.2.0~dev",
                        f"Architecture: {architecture}",
                    ])
                    self.assertIn("libc6", metadata[3])
                    self.assertIn("libstdc++6", metadata[3])
                    self.assertNotIn("python", metadata[3].lower())

                    extracted = root / f"extract-{architecture}"
                    subprocess.run(
                        ["dpkg-deb", "--extract", str(package), str(extracted)],
                        check=True,
                    )
                    executable = extracted / "usr" / "bin" / "chad"
                    self.assertTrue(executable.is_file())
                    self.assertTrue(executable.stat().st_mode & 0o111)
                    self.assertFalse((extracted / "usr" / "lib" / "chad").exists())

    def test_rejects_binary_for_the_wrong_architecture(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            binary = root / "wrong-arch"
            binary.write_bytes(fake_elf(62))
            binary.chmod(0o755)
            result = subprocess.run(
                [
                    sys.executable, str(BUILDER),
                    "--binary", str(binary),
                    "--architecture", "arm64",
                    "--output", str(root / "dist"),
                    "--root", str(ROOT),
                ],
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("architecture mismatch", result.stderr.lower())

    def test_rejects_unsupported_architecture(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            binary = root / "chad-i386"
            binary.write_bytes(fake_elf(3))
            result = subprocess.run(
                [
                    sys.executable, str(BUILDER),
                    "--binary", str(binary),
                    "--architecture", "i386",
                    "--output", str(root / "dist"),
                    "--root", str(ROOT),
                ],
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
