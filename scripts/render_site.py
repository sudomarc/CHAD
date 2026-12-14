#!/usr/bin/env python3
"""Render the CHAD installation site for the current TypeScript release."""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path


def debian_version(version: str) -> str:
    release, separator, prerelease = version.partition("-")
    return f"{release}~{prerelease}" if separator else release


def render(version: str, apt_enabled: bool, output: Path, root: Path) -> None:
    source = root / "site" / "index.html"
    if not source.is_file():
        raise FileNotFoundError(f"Site template not found: {source}")

    package = json.loads((root / "package.json").read_text(encoding="utf-8"))
    if package.get("version") != version:
        raise RuntimeError(
            f"Requested site version {version!r} differs from package.json "
            f"({package.get('version')!r})."
        )

    output.mkdir(parents=True, exist_ok=True)
    deb_version = debian_version(version)
    available = all(
        (output / "downloads" / f"chad_{deb_version}_{architecture}.deb").is_file()
        for architecture in ("amd64", "arm64")
    )
    html = source.read_text(encoding="utf-8")
    replacements = {
        "__CHAD_VERSION__": version,
        "__CHAD_DEB_VERSION__": deb_version,
        "__CHAD_APT_ENABLED__": str(apt_enabled).lower(),
        "__CHAD_PACKAGE_AVAILABLE__": str(available).lower(),
        "__CHAD_AMD64_PACKAGE__": f"chad_{deb_version}_amd64.deb",
        "__CHAD_ARM64_PACKAGE__": f"chad_{deb_version}_arm64.deb",
    }
    for old, new in replacements.items():
        html = html.replace(old, new)
    if "__CHAD_" in html:
        raise RuntimeError("Installation site contains an unresolved release placeholder.")

    (output / "index.html").write_text(html, encoding="utf-8")
    (output / ".nojekyll").touch()
    static_dir = root / "site" / "assets"
    if static_dir.is_dir():
        shutil.copytree(static_dir, output / "assets", dirs_exist_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", required=True)
    parser.add_argument("--apt-enabled", choices=("true", "false"), required=True)
    parser.add_argument("--output", type=Path, default=Path("public"))
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1])
    args = parser.parse_args()
    render(args.version, args.apt_enabled == "true", args.output.resolve(), args.root.resolve())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
