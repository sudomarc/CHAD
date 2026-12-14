#!/usr/bin/env python3
"""Build the native x86-64 Debian package from CHAD's TypeScript CLI."""

from __future__ import annotations

import argparse
import json
import platform
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

SEMVER = re.compile(
    r"^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)"
    r"(?:-([0-9A-Za-z.-]+))?(?:\\+([0-9A-Za-z.-]+))?$"
)


def run(command: list[str], *, cwd: Path | None = None) -> str:
    result = subprocess.run(
        command,
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout


def project_version(root: Path) -> str:
    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    version = package.get("version")
    if not isinstance(version, str) or not SEMVER.fullmatch(version):
        raise ValueError("package.json must contain a valid SemVer version.")
    version_source = (root / "src" / "cli" / "version.ts").read_text(encoding="utf-8")
    match = re.search(r"""__version__\\s*=\\s*['"]([^'"]+)['"]""", version_source)
    if not match or match.group(1) != version:
        raise RuntimeError(
            "package.json version and src/cli/version.ts must match before packaging."
        )
    return version


def debian_version(version: str) -> str:
    """Map SemVer prerelease hyphens to Debian's lower-than-release tilde."""
    if not SEMVER.fullmatch(version):
        raise ValueError(f"Invalid SemVer version: {version}")
    return version.replace("-", "~", 1)


def build_package(version: str, output_dir: Path, root: Path) -> Path:
    actual_version = project_version(root)
    if version != actual_version:
        raise ValueError(
            f"Requested version {version} does not match source version {actual_version}."
        )
    if platform.machine().lower() not in {"x86_64", "amd64"}:
        raise RuntimeError("This builder currently produces Linux amd64 packages only.")

    bun = shutil.which("bun")
    dpkg_deb = shutil.which("dpkg-deb")
    ldd = shutil.which("ldd")
    if not bun:
        raise RuntimeError("Bun is required; install Bun before building CHAD.")
    if not dpkg_deb:
        raise RuntimeError("dpkg-deb is required; install the dpkg package tools.")
    if not ldd:
        raise RuntimeError("ldd is required to verify the compiled executable.")

    output_dir.mkdir(parents=True, exist_ok=True)
    package_version = debian_version(version)
    package = output_dir / f"chad_{package_version}_amd64.deb"

    with tempfile.TemporaryDirectory(prefix="chad-deb-") as temp:
        staging = Path(temp) / "package"
        control_dir = staging / "DEBIAN"
        binary_dir = staging / "usr" / "bin"
        doc_dir = staging / "usr" / "share" / "doc" / "chad"
        control_dir.mkdir(parents=True)
        binary_dir.mkdir(parents=True)
        doc_dir.mkdir(parents=True)

        executable = binary_dir / "chad"
        run(
            [
                bun,
                "build",
                "--compile",
                "--outfile",
                str(executable),
                "src/cli/index.ts",
            ],
            cwd=root,
        )
        executable.chmod(0o755)

        version_check = subprocess.run(
            [str(executable), "--version"],
            check=True,
            capture_output=True,
            text=True,
        )
        if version_check.stdout.strip() != f"chad {version}":
            raise RuntimeError(
                "Compiled CHAD version check failed: "
                f"{version_check.stdout.strip()!r}"
            )

        help_check = subprocess.run(
            [str(executable), "--help"],
            check=True,
            capture_output=True,
            text=True,
        )
        if "Usage:" not in help_check.stdout and "Options:" not in help_check.stdout:
            raise RuntimeError("Compiled CHAD did not return its CLI help output.")

        linked = subprocess.run(
            [ldd, str(executable)],
            check=True,
            capture_output=True,
            text=True,
        )
        if "not found" in linked.stdout or "not found" in linked.stderr:
            raise RuntimeError(
                "Compiled CHAD has unresolved shared-library dependencies:\\n"
                f"{linked.stdout}\\n{linked.stderr}"
            )

        control = (
            "Package: chad\\n"
            f"Version: {package_version}\\n"
            "Section: utils\\n"
            "Priority: optional\\n"
            "Architecture: amd64\\n"
            "Maintainer: CHAD maintainers <chad@localhost>\\n"
            "Depends: libc6 (>= 2.35), libstdc++6\\n"
            "Homepage: https://github.com/sudomarc/CHAD\\n"
            "Description: Local-first TypeScript software engineering agent\\n"
            " CHAD is a standalone Bun-compiled CLI and agent runtime.\\n"
        )
        (control_dir / "control").write_text(control, encoding="utf-8")
        (doc_dir / "VERSION").write_text(
            f"CHAD {version} (Debian package {package_version})\\n",
            encoding="utf-8",
        )

        subprocess.run(
            [dpkg_deb, "--build", "--root-owner-group", str(staging), str(package)],
            check=True,
            capture_output=True,
            text=True,
        )

    metadata = run(
        [dpkg_deb, "--field", str(package), "Package", "Version", "Architecture"]
    ).splitlines()
    expected = ["Package: chad", f"Version: {package_version}", "Architecture: amd64"]
    if metadata != expected:
        package.unlink(missing_ok=True)
        raise RuntimeError(f"Unexpected Debian package metadata: {metadata!r}")

    extracted_version = subprocess.run(
        [dpkg_deb, "--field", str(package), "Depends"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    if "python3" in extracted_version.lower():
        package.unlink(missing_ok=True)
        raise RuntimeError("The TypeScript package must not depend on Python.")

    return package


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", default=None, help="Must match package.json.")
    parser.add_argument("--output", type=Path, default=Path("dist"))
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()

    root = args.root.resolve()
    try:
        version = args.version or project_version(root)
        package = build_package(version, args.output.resolve(), root)
    except (OSError, RuntimeError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"build_typescript_deb: {exc}", file=sys.stderr)
        return 1

    print(f"Built {package}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
