#!/usr/bin/env python3
"""Package a compiled CHAD TypeScript executable as an architecture-specific .deb."""

from __future__ import annotations

import argparse
import json
import re
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

SEMVER_RE = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$"
)
ELF_MACHINES = {"amd64": 62, "arm64": 183}


def project_version(root: Path) -> str:
    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    version = package.get("version")
    match = SEMVER_RE.fullmatch(version or "")
    if not match:
        raise ValueError("package.json must contain a valid MAJOR.MINOR.PATCH SemVer version.")

    source = (root / "src" / "cli" / "version.ts").read_text(encoding="utf-8")
    source_match = re.search(
        r"""export\s+const\s+__version__\s*=\s*['"]([^'"]+)['"]""",
        source,
    )
    if not source_match or source_match.group(1) != version:
        actual = source_match.group(1) if source_match else "missing"
        raise RuntimeError(
            f"Version mismatch: package.json is {version!r}, src/cli/version.ts is {actual!r}."
        )
    return version


def debian_version(version: str) -> str:
    """Map SemVer prereleases to Debian ordering (0.2.0-dev -> 0.2.0~dev)."""
    match = SEMVER_RE.fullmatch(version)
    if not match:
        raise ValueError(f"Invalid semantic version: {version!r}")
    major, minor, patch, prerelease = match.groups()
    base = f"{major}.{minor}.{patch}"
    return f"{base}~{prerelease}" if prerelease else base


def verify_elf(binary: Path, architecture: str) -> None:
    with binary.open("rb") as stream:
        header = stream.read(20)
    if len(header) < 20 or header[:4] != b"\x7fELF":
        raise RuntimeError(f"Compiled executable is not an ELF binary: {binary}")
    if header[4] != 2:
        raise RuntimeError("CHAD Debian packages require a 64-bit ELF executable.")
    if header[5] not in (1, 2):
        raise RuntimeError("Unsupported ELF byte order.")
    endian = "<" if header[5] == 1 else ">"
    machine = struct.unpack(f"{endian}H", header[18:20])[0]
    expected = ELF_MACHINES[architecture]
    if machine != expected:
        raise RuntimeError(
            f"Executable architecture mismatch: {architecture} requires ELF machine "
            f"{expected}, received {machine}."
        )


def build_package(binary: Path, architecture: str, output_dir: Path, root: Path) -> Path:
    if architecture not in ELF_MACHINES:
        raise ValueError(f"Unsupported architecture {architecture!r}; use amd64 or arm64.")
    if not binary.is_file():
        raise FileNotFoundError(f"Compiled CHAD executable not found: {binary}")
    if not shutil.which("dpkg-deb"):
        raise RuntimeError("dpkg-deb is required; install the dpkg package tools.")

    version = project_version(root)
    package_version = debian_version(version)
    verify_elf(binary, architecture)

    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / f"chad_{package_version}_{architecture}.deb"

    with tempfile.TemporaryDirectory(prefix="chad-deb-") as temp:
        staging = Path(temp) / "package"
        control_dir = staging / "DEBIAN"
        binary_dir = staging / "usr" / "bin"
        control_dir.mkdir(parents=True)
        binary_dir.mkdir(parents=True)
        # dpkg-deb refuses a control directory whose mode depends on the
        # umask of the builder (0770 under umask 0027): the modes of the
        # package are set explicitly.
        for directory in (staging, control_dir, staging / "usr", binary_dir):
            directory.chmod(0o755)
        executable = binary_dir / "chad"
        shutil.copy2(binary, executable)
        executable.chmod(0o755)

        control = (
            "Package: chad\n"
            f"Version: {package_version}\n"
            "Section: utils\n"
            "Priority: optional\n"
            f"Architecture: {architecture}\n"
            "Maintainer: CHAD maintainers <chad@localhost>\n"
            "Depends: libc6 (>= 2.17), libstdc++6\n"
            "Homepage: https://github.com/sudomarc/CHAD\n"
            "Description: Local-first software engineering agent\n"
            " Standalone TypeScript/Node.js CHAD executable.\n"
        )
        (control_dir / "control").write_text(control, encoding="utf-8")
        (control_dir / "control").chmod(0o644)

        subprocess.run(
            ["dpkg-deb", "--build", "--root-owner-group", str(staging), str(output)],
            check=True,
        )

    metadata = subprocess.run(
        ["dpkg-deb", "--field", str(output), "Package", "Version", "Architecture"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.splitlines()
    expected_metadata = [
        "Package: chad",
        f"Version: {package_version}",
        f"Architecture: {architecture}",
    ]
    if metadata != expected_metadata:
        output.unlink(missing_ok=True)
        raise RuntimeError(f"Unexpected Debian package metadata: {metadata!r}")

    return output


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, required=True, help="Compiled CHAD ELF executable")
    parser.add_argument("--architecture", choices=tuple(ELF_MACHINES), required=True)
    parser.add_argument("--output", type=Path, default=Path("dist"))
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()

    try:
        package = build_package(
            args.binary.resolve(),
            args.architecture,
            args.output.resolve(),
            args.root.resolve(),
        )
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"build_deb: {exc}", file=sys.stderr)
        return 1

    print(f"Built {package}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
